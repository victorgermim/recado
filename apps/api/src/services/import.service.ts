import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  automationTimestampInZone,
  buildDuplicateKey,
  buildTemplateVariables,
  duplicateKeyHasDates,
  normalizeColumnHeader,
  PENDING_STATUSES,
  SENT_STATUSES,
  todayIsoInTimezone,
  toIsoDate,
  validateAndNormalizePhone,
} from '@recado/shared';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';

/** Lista de até 5 mil clientes com folga; acima disso a importação deve ser dividida. */
export const MAX_IMPORT_ROWS = 10_000;
/** Mensagem cujo horário passou há mais que isso não é mais enviada (ex.: boas-vindas atrasadas). */
export const EXPIRA_APOS_MS = 48 * 60 * 60 * 1000;
const LOTE = 1000;

const optionalText = z.string().trim().max(500).optional().nullable();

export const importRowSchema = z.object({
  nome: z.string().trim().min(1).max(200),
  telefone: z.string().trim().min(8).max(40),
  hotel: optionalText,
  checkin: optionalText,
  checkout: optionalText,
  horario: optionalText,
  passeio: optionalText,
  voo: optionalText,
  /** Demais colunas da lista (nome da coluna -> valor). */
  extras: z.record(z.string(), z.string().max(2000)).optional(),
  /** Modo único: variáveis já mapeadas no assistente. */
  variaveis: z.array(z.string().max(2000)).optional(),
});

export const importSchema = z.object({
  nome: z.string().trim().min(1).max(200),
  origem: z.string().trim().max(300).optional().nullable(),
  modo: z.enum(['jornada', 'unico']),
  cadencia: z.enum(['rapida', 'segura', 'conservadora']).default('segura'),
  /** "Enviar por": número escolhido. Nulo = automático. */
  senderId: z.string().trim().min(1).optional().nullable(),
  template: z.string().trim().min(1).optional().nullable(),
  corpoCustomizado: z.string().optional().nullable(),
  agendadaPara: z.number().optional().nullable(),
  /** Duplicatas e linhas repetidas: o padrão é não enviar de novo. */
  duplicatas: z.enum(['pular', 'incluir']).default('pular'),
  /** Etapas da jornada habilitadas especificamente para este envio (sem alterar a regra global). */
  etapas: z.array(z.enum(['boas_vindas', 'volte_sempre'])).min(1).optional(),
  /** Quando 100% da lista for duplicata/expirada, permite salvar clientes e reservas sem criar envio. */
  apenasAtualizar: z.boolean().default(false),
  linhas: z.array(importRowSchema).min(1).max(MAX_IMPORT_ROWS),
});

export type ImportInput = z.infer<typeof importSchema>;
type ImportRow = z.infer<typeof importRowSchema>;

export type Situacao =
  | 'ok'
  | 'atrasada'
  | 'duplicata'
  | 'repetida'
  | 'expirada'
  | 'sem_dados'
  | 'opt_out';

export interface PlannedMessage {
  linha: number;
  telefone: string;
  nome: string;
  tipo: 'boas_vindas' | 'volte_sempre' | 'unico';
  templateNome: string;
  variaveis: string[];
  agendadaPara: number | null;
  chave: string;
  situacao: Situacao;
  duplicataDe?: { campanhaId: string; campanhaNome: string; status: string };
}

interface PlannedRow {
  linha: number;
  telefone: string;
  dados: ImportRow;
}

export class ImportError extends Error {
  constructor(
    message: string,
    public statusCode = 400
  ) {
    super(message);
  }
}

/** Situações que viram mensagem na fila. Duplicata/repetida só entram se o operador pedir. */
function vaiDisparar(situacao: Situacao, duplicatas: ImportInput['duplicatas']) {
  if (situacao === 'ok' || situacao === 'atrasada') return true;
  return duplicatas === 'incluir' && (situacao === 'duplicata' || situacao === 'repetida');
}

function minMaxNumbers(values: number[]): { min: number; max: number } | null {
  if (values.length === 0) return null;
  let min = values[0];
  let max = values[0];
  for (let i = 1; i < values.length; i++) {
    const v = values[i];
    if (v < min) min = v;
    if (v > max) max = v;
  }
  return { min, max };
}

const CONTACT_FIELD_ALIASES: Record<string, 'email' | 'agencia' | 'documento'> = {
  email: 'email',
  'e mail': 'email',
  agencia: 'agencia',
  operadora: 'agencia',
  'agencia operadora': 'agencia',
  cpf: 'documento',
  documento: 'documento',
  passaporte: 'documento',
  rg: 'documento',
};

/** E-mail, agência e documento quando a lista traz essas colunas (vão para o cadastro do cliente). */
export function contactFieldsFromExtras(extras: Record<string, string> | undefined) {
  const out: { email?: string; agencia?: string; documento?: string } = {};
  for (const [col, value] of Object.entries(extras ?? {})) {
    const field = CONTACT_FIELD_ALIASES[normalizeColumnHeader(col)];
    if (field && value.trim() && !out[field]) out[field] = value.trim();
  }
  return out;
}

/**
 * Calcula, sem gravar nada, o que a lista vai gerar: um envio por regra ativa (jornada) ou um
 * envio por linha (único), com horário no fuso da operação, e a situação de cada um.
 */
export async function planImport(input: ImportInput, now = new Date()) {
  const timeZone = env.sendTimezone;
  const today = todayIsoInTimezone(now, timeZone);

  const rows: PlannedRow[] = [];
  let invalidas = 0;
  input.linhas.forEach((dados, idx) => {
    const phone = validateAndNormalizePhone(dados.telefone);
    if (phone.erro) {
      invalidas++;
      return;
    }
    rows.push({ linha: idx + 1, telefone: phone.numero, dados });
  });

  const templates = await prisma.template.findMany();
  const tplByName = new Map(templates.map((t) => [t.nome, t]));
  // Só é chamado para modelos que existem (regras filtradas / modelo do modo único validado).
  const variaveisDo = (nome: string) => tplByName.get(nome)!.variaveis as string[];

  const planned: PlannedMessage[] = [];
  const valoresDe = (row: PlannedRow) => row.dados as unknown as Record<string, string | null | undefined>;

  if (input.modo === 'jornada') {
    const allowedIds = input.etapas ?? ['boas_vindas', 'volte_sempre'];
    const rules = await prisma.automationRule.findMany({
      where: { id: { in: allowedIds }, ativa: true },
      orderBy: { id: 'asc' },
    });
    const activeRules = rules.filter((r) => tplByName.has(r.templateNome));
    if (activeRules.length === 0) {
      throw new ImportError('Nenhuma automação de check-in/check-out ativa com modelo válido.');
    }
    for (const row of rows) {
      for (const rule of activeRules) {
        const refDate = rule.referencia === 'checkin' ? row.dados.checkin : row.dados.checkout;
        const ts = automationTimestampInZone(
          refDate,
          rule.direcao === 'antes' ? 'antes' : 'depois',
          rule.dias,
          rule.horario,
          timeZone
        );
        if (ts === null) continue; // a linha não tem a data desta regra
        const variaveis = buildTemplateVariables(valoresDe(row), variaveisDo(rule.templateNome));
        let situacao: Situacao = 'ok';
        if (variaveis.some((v) => !v.trim())) situacao = 'sem_dados';
        else if (rule.referencia === 'checkin' && toIsoDate(row.dados.checkin) < today) situacao = 'expirada';
        else if (ts < now.getTime() - EXPIRA_APOS_MS) situacao = 'expirada';
        else if (ts < now.getTime()) situacao = 'atrasada';
        planned.push({
          linha: row.linha,
          telefone: row.telefone,
          nome: row.dados.nome,
          tipo: rule.id as 'boas_vindas' | 'volte_sempre',
          templateNome: rule.templateNome,
          variaveis,
          agendadaPara: ts,
          chave: buildDuplicateKey(row.telefone, row.dados.checkin, row.dados.checkout, rule.id),
          situacao,
        });
      }
    }
  } else {
    const templateNome = input.template ?? '';
    const tpl = tplByName.get(templateNome);
    if (!tpl) {
      throw new ImportError('Escolha um modelo de mensagem válido.');
    }
    for (const row of rows) {
      const variaveis = row.dados.variaveis ?? buildTemplateVariables(valoresDe(row), tpl.variaveis as string[]);
      planned.push({
        linha: row.linha,
        telefone: row.telefone,
        nome: row.dados.nome,
        tipo: 'unico',
        templateNome,
        variaveis,
        agendadaPara: input.agendadaPara ?? null,
        chave: buildDuplicateKey(row.telefone, row.dados.checkin, row.dados.checkout, tpl.id),
        situacao: variaveis.some((v) => !v.trim()) ? 'sem_dados' : 'ok',
      });
    }
  }

  const phones = [...new Set(rows.map((r) => r.telefone))];
  const [optOuts, existentes] = await Promise.all([
    prisma.contact.findMany({ where: { telefone: { in: phones }, optOut: true }, select: { telefone: true } }),
    prisma.contact.count({ where: { telefone: { in: phones } } }),
  ]);
  const optOutSet = new Set(optOuts.map((c) => c.telefone));

  // Duplicatas: mesma chave já na fila ou já enviada (sem datas, só o que ainda está na fila).
  const candidatas = planned.filter((m) => m.situacao === 'ok' || m.situacao === 'atrasada');
  const keys = [...new Set(candidatas.map((m) => m.chave))];
  const existing = await prisma.campaignMessage.findMany({
    where: { chaveDuplicata: { in: keys }, status: { in: [...PENDING_STATUSES, ...SENT_STATUSES] } },
    select: { chaveDuplicata: true, status: true, campaignId: true, campaign: { select: { nome: true } } },
    orderBy: { atualizado: 'desc' },
  });
  const pending = new Set<string>(PENDING_STATUSES);
  const existingByKey = new Map<string, (typeof existing)[number]>();
  for (const m of existing) {
    const key = m.chaveDuplicata!;
    if (!duplicateKeyHasDates(key) && !pending.has(m.status)) continue;
    if (!existingByKey.has(key)) existingByKey.set(key, m);
  }

  const seenInList = new Set<string>();
  for (const m of planned) {
    if (optOutSet.has(m.telefone)) {
      m.situacao = 'opt_out';
      continue;
    }
    if (m.situacao !== 'ok' && m.situacao !== 'atrasada') continue;
    const dup = existingByKey.get(m.chave);
    if (dup) {
      m.situacao = 'duplicata';
      m.duplicataDe = { campanhaId: dup.campaignId, campanhaNome: dup.campaign.nome, status: dup.status };
    } else if (seenInList.has(m.chave)) {
      m.situacao = 'repetida';
    }
    seenInList.add(m.chave);
  }

  const contagem: Record<Situacao, number> = {
    ok: 0,
    atrasada: 0,
    duplicata: 0,
    repetida: 0,
    expirada: 0,
    sem_dados: 0,
    opt_out: 0,
  };
  for (const m of planned) contagem[m.situacao]++;
  const enviar = planned.filter((m) => vaiDisparar(m.situacao, input.duplicatas));
  const horariosRange = minMaxNumbers(enviar.map((m) => m.agendadaPara ?? now.getTime()));

  return {
    rows,
    planned,
    enviar,
    resumo: {
      linhas: input.linhas.length,
      invalidas,
      clientes: phones.length,
      clientesNovos: phones.length - existentes,
      envios: enviar.length,
      porTipo: {
        boas_vindas: enviar.filter((m) => m.tipo === 'boas_vindas').length,
        volte_sempre: enviar.filter((m) => m.tipo === 'volte_sempre').length,
        unico: enviar.filter((m) => m.tipo === 'unico').length,
      },
      primeiroEnvio: horariosRange ? horariosRange.min : null,
      ultimoEnvio: horariosRange ? horariosRange.max : null,
      ...contagem,
    },
  };
}

export type ImportPlan = Awaited<ReturnType<typeof planImport>>;

/** Prévia para o assistente: totais e só as linhas que pedem atenção (até 500). */
export function serializePreview(plan: ImportPlan) {
  const atencao = plan.planned
    .filter((m) => m.situacao !== 'ok')
    .slice(0, 500)
    .map((m) => ({
      linha: m.linha,
      telefone: m.telefone,
      nome: m.nome,
      tipo: m.tipo,
      template: m.templateNome,
      agendadaPara: m.agendadaPara ?? undefined,
      situacao: m.situacao,
      duplicataDe: m.duplicataDe,
    }));
  return { resumo: plan.resumo, atencao };
}

function reservaKey(telefone: string, checkin: string, checkout: string, nome: string) {
  return `${telefone}|${checkin}|${checkout}|${nome.trim().toLowerCase()}`;
}

const isoToDate = (iso: string) => (iso ? new Date(`${iso}T00:00:00.000Z`) : null);

export interface CommitImportResult {
  campaignId: string | null;
  clientes: number;
  reservasNovas: number;
}

/**
 * Grava clientes e reservas de todas as linhas válidas da lista, e a fila de envio quando houver
 * mensagens para enviar (ou apenas atualiza cadastros quando `apenasAtualizar` está ativo).
 */
export async function commitImport(input: ImportInput, now = new Date()): Promise<CommitImportResult> {
  const plan = await planImport(input, now);
  if (plan.rows.length === 0) {
    throw new ImportError('Nenhum cliente com telefone válido na lista.');
  }
  const criarDisparo = !input.apenasAtualizar && plan.enviar.length > 0;
  if (!criarDisparo && !input.apenasAtualizar) {
    throw new ImportError('Nada para enviar: todas as mensagens são duplicatas, já passaram ou faltam dados.');
  }
  if (criarDisparo && input.senderId) {
    const sender = await prisma.whatsappConnection.findUnique({ where: { id: input.senderId } });
    if (!sender) throw new ImportError('O número escolhido para enviar não existe mais.');
  }

  const campaignId = criarDisparo ? `c${now.getTime()}` : null;
  const phones = [...new Set(plan.rows.map((r) => r.telefone))];

  const futuros = plan.enviar.map((m) => m.agendadaPara).filter((t): t is number => t !== null);
  const futurosRange = minMaxNumbers(futuros);
  const campaignAgendada =
    input.modo === 'unico'
      ? input.agendadaPara ?? null
      : futurosRange && futuros.length === plan.enviar.length && futurosRange.min > now.getTime()
        ? futurosRange.min
        : null;

  let reservasNovas = 0;

  await prisma.$transaction(
    async (tx) => {
      if (campaignId) {
        await tx.campaign.create({
          data: {
            id: campaignId,
            nome: input.nome,
            canal: 'chatwoot',
            templateNome: input.modo === 'unico' ? input.template! : plan.enviar[0].templateNome,
            corpoCustomizado: input.modo === 'unico' ? input.corpoCustomizado ?? null : null,
            tipoAutomacao: input.modo === 'jornada' ? 'jornada' : null,
            cadencia: input.cadencia,
            origem: input.origem ?? '',
            criadaEm: now,
            agendadaPara: campaignAgendada ? new Date(campaignAgendada) : null,
            senderId: input.senderId ?? null,
          },
        });
      }

      // Clientes: toda linha válida da lista cria ou enriquece campos vazios (nunca sobrescreve edições).
      const mergedByPhone = new Map<
        string,
        { telefone: string; nome: string; email?: string; agencia?: string; documento?: string }
      >();
      for (const r of plan.rows) {
        const extraFields = contactFieldsFromExtras(r.dados.extras);
        const cur = mergedByPhone.get(r.telefone);
        if (!cur) {
          mergedByPhone.set(r.telefone, { telefone: r.telefone, nome: r.dados.nome, ...extraFields });
        } else {
          if (!cur.email && extraFields.email) cur.email = extraFields.email;
          if (!cur.agencia && extraFields.agencia) cur.agencia = extraFields.agencia;
          if (!cur.documento && extraFields.documento) cur.documento = extraFields.documento;
        }
      }
      const contactRows = phones.map((tel) => mergedByPhone.get(tel)!);
      for (let i = 0; i < contactRows.length; i += LOTE) {
        const lote = contactRows.slice(i, i + LOTE);
        await tx.$executeRaw`
          INSERT INTO contacts (telefone, nome, email, agencia, documento, criado_em, atualizado_em)
          SELECT t.telefone, t.nome, t.email, t.agencia, t.documento, ${now}, ${now}
          FROM unnest(
            ${lote.map((c) => c.telefone)}::text[],
            ${lote.map((c) => c.nome)}::text[],
            ${lote.map((c) => c.email ?? null)}::text[],
            ${lote.map((c) => c.agencia ?? null)}::text[],
            ${lote.map((c) => c.documento ?? null)}::text[]
          ) AS t(telefone, nome, email, agencia, documento)
          ON CONFLICT (telefone) DO UPDATE SET
            nome = COALESCE(contacts.nome, EXCLUDED.nome),
            email = COALESCE(contacts.email, EXCLUDED.email),
            agencia = COALESCE(contacts.agencia, EXCLUDED.agencia),
            documento = COALESCE(contacts.documento, EXCLUDED.documento),
            atualizado_em = ${now}`;
      }

      // Reservas: registra todas as estadias válidas da lista (inclusive acompanhantes da família).
      const existingReservas = await tx.reserva.findMany({
        where: { telefone: { in: phones } },
        select: { id: true, telefone: true, checkin: true, checkout: true, nomePassageiro: true },
      });
      const toIso = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : '');
      const reservaIdByKey = new Map(
        existingReservas.map((r) => [reservaKey(r.telefone, toIso(r.checkin), toIso(r.checkout), r.nomePassageiro), r.id])
      );
      const reservaIdByLinha = new Map<number, string>();
      const novasReservas: Array<Record<string, unknown>> = [];
      for (const r of plan.rows) {
        const checkinIso = toIsoDate(r.dados.checkin);
        const checkoutIso = toIsoDate(r.dados.checkout);
        const key = reservaKey(r.telefone, checkinIso, checkoutIso, r.dados.nome);
        let id = reservaIdByKey.get(key);
        if (!id) {
          id = `r-${randomUUID()}`;
          reservaIdByKey.set(key, id);
          novasReservas.push({
            id,
            telefone: r.telefone,
            nomePassageiro: r.dados.nome,
            hotel: r.dados.hotel || null,
            checkin: isoToDate(checkinIso),
            checkout: isoToDate(checkoutIso),
            horario: r.dados.horario || null,
            passeio: r.dados.passeio || null,
            voo: r.dados.voo || null,
            dadosExtras: r.dados.extras ?? {},
            campaignId,
            criadaEm: now,
          });
        }
        reservaIdByLinha.set(r.linha, id);
      }
      reservasNovas = novasReservas.length;
      for (let i = 0; i < novasReservas.length; i += LOTE) {
        await tx.reserva.createMany({ data: novasReservas.slice(i, i + LOTE) as any });
      }

      if (campaignId) {
        const rowByLinha = new Map(plan.rows.map((r) => [r.linha, r]));
        const mensagens = plan.enviar.map((m, idx) => {
          const r = rowByLinha.get(m.linha)!;
          return {
            id: `${campaignId}-${String(idx).padStart(5, '0')}`,
            campaignId,
            nome: m.nome,
            telefone: m.telefone,
            variaveis: m.variaveis,
            checkin: r.dados.checkin ?? null,
            checkout: r.dados.checkout ?? null,
            agendadaPara: m.agendadaPara ? new Date(m.agendadaPara) : null,
            status: 'na_fila',
            reservaId: reservaIdByLinha.get(m.linha)!,
            tipo: m.tipo,
            templateNome: m.templateNome,
            corpoCustomizado: input.modo === 'unico' ? input.corpoCustomizado ?? null : null,
            chaveDuplicata: m.chave,
          };
        });
        for (let i = 0; i < mensagens.length; i += LOTE) {
          await tx.campaignMessage.createMany({ data: mensagens.slice(i, i + LOTE) });
        }
      }
    },
    { timeout: 120_000, maxWait: 10_000 }
  );

  return { campaignId, clientes: phones.length, reservasNovas };
}
