import { randomUUID } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { normalizeColumnHeader, PENDING_STATUSES, validateAndNormalizePhone } from '@recado/shared';
import { prisma } from '../config/prisma.js';
import { isAdmin, requireAdmin, requireAuth } from '../middleware/auth.middleware.js';
import { recordAuditLog } from '../services/audit.service.js';
import { cancelOptedOutMessages } from '../workers/dispatch.worker.js';

const optOutBodySchema = z.object({
  motivo: z.string().trim().max(500).optional(),
});

const listQuerySchema = z.object({
  q: z.string().trim().max(80).default(''),
  etiqueta: z.string().trim().max(60).default(''),
  origemCliente: z.string().trim().max(120).default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const optionalField = (max: number) => z.string().trim().max(max).nullable().optional();

const updateContactSchema = z.object({
  nome: optionalField(200),
  email: z.union([z.string().trim().email().max(200), z.literal('')]).nullable().optional(),
  documento: optionalField(40),
  origemCliente: optionalField(120),
  observacoes: optionalField(5000),
  etiquetas: z.array(z.string().trim().min(1).max(40)).max(30).optional(),
  camposExtras: z.record(z.string(), z.union([z.string().max(2000), z.number(), z.null()])).optional(),
});

const createContactSchema = updateContactSchema.extend({
  nome: z.string().trim().min(1).max(200),
  telefone: z.string().trim().min(8).max(40),
});

const FIELD_TYPES = ['texto', 'numero', 'data', 'lista'] as const;

const createFieldSchema = z.object({
  rotulo: z.string().trim().min(1).max(60),
  tipo: z.enum(FIELD_TYPES).default('texto'),
  opcoes: z.array(z.string().trim().min(1).max(60)).max(50).default([]),
});

const updateFieldSchema = z.object({
  rotulo: z.string().trim().min(1).max(60).optional(),
  opcoes: z.array(z.string().trim().min(1).max(60)).max(50).optional(),
  ordem: z.number().int().min(0).max(1000).optional(),
  ativo: z.boolean().optional(),
});

/** Documento (CPF/passaporte) é dado sensível: quem não é admin vê só o final. */
export function maskDocument(doc: string | null): string | null {
  if (!doc) return null;
  return doc.length <= 4 ? '••••' : `•••• ${doc.slice(-4)}`;
}

/** undefined = não mexe; vazio = apaga. */
function emptyToNull(v: string | null | undefined) {
  if (v === undefined) return undefined;
  return v?.trim() ? v.trim() : null;
}

function fieldKeyFromLabel(rotulo: string) {
  return normalizeColumnHeader(rotulo)
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '');
}

function normalizePhoneParam(raw: string): string | null {
  const res = validateAndNormalizePhone(decodeURIComponent(raw));
  return res.erro ? null : res.numero;
}

const isoDay = (d: Date | null) => (d ? d.toISOString().slice(0, 10) : undefined);

function serializeContact(c: any, admin: boolean) {
  return {
    telefone: c.telefone,
    nome: c.nome ?? undefined,
    email: c.email ?? undefined,
    documento: (admin ? c.documento : maskDocument(c.documento)) ?? undefined,
    origemCliente: c.origemCliente ?? undefined,
    observacoes: c.observacoes ?? undefined,
    etiquetas: c.etiquetas,
    camposExtras: c.camposExtras,
    optOut: c.optOut,
    temWhatsapp: c.temWhatsapp ?? undefined,
    senderId: c.senderId ?? undefined,
    ultimoEnvioEm: c.ultimoEnvioEm ? c.ultimoEnvioEm.getTime() : undefined,
    ultimaRespostaEm: c.ultimaRespostaEm ? c.ultimaRespostaEm.getTime() : undefined,
    criadoEm: c.criadoEm.getTime(),
  };
}

const SENSITIVE_EXTRA_RE = /\b(cpf|rg|passaporte|documento|doc|cnh|identidade|cin)\b/;

export function isSensitiveExtraHeader(header: string): boolean {
  return SENSITIVE_EXTRA_RE.test(normalizeColumnHeader(header));
}

function sanitizeReservaExtras(extras: unknown, admin: boolean): Record<string, string> {
  const raw = extras as Record<string, string>;
  if (admin) return raw;
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    out[k] = isSensitiveExtraHeader(k) ? (maskDocument(String(v)) ?? '') : v;
  }
  return out;
}

function serializeReserva(r: any, admin: boolean) {
  return {
    id: r.id,
    nomeCliente: r.nomeCliente,
    unidade: r.unidade ?? undefined,
    inicio: isoDay(r.inicio),
    fim: isoDay(r.fim),
    horario: r.horario ?? undefined,
    servico: r.servico ?? undefined,
    observacao: r.observacao ?? undefined,
    dadosExtras: sanitizeReservaExtras(r.dadosExtras, admin),
    campanhaId: r.campaignId ?? undefined,
    criadaEm: r.criadaEm.getTime(),
  };
}

async function resolveCamposExtras(
  atuais: Record<string, unknown>,
  novos?: Record<string, string | number | null>
): Promise<{ ok: true; value?: Record<string, unknown> } | { ok: false; error: string }> {
  if (!novos) return { ok: true, value: undefined };
  const campos = await prisma.campoCliente.findMany({ where: { ativo: true } });
  const validos = new Set(campos.map((c) => c.chave));
  const desconhecidos = Object.keys(novos).filter((k) => !validos.has(k));
  if (desconhecidos.length) {
    return { ok: false, error: `Campo desconhecido: ${desconhecidos.join(', ')}` };
  }
  return { ok: true, value: { ...atuais, ...novos } };
}

export async function contactsRoutes(app: FastifyInstance) {
  /** Quem pediu para não receber mensagens (mais recentes primeiro). */
  app.get('/api/contacts/opt-out', { preHandler: requireAuth }, async () => {
    const [contatos, total] = await Promise.all([
      prisma.contact.findMany({
        where: { optOut: true },
        orderBy: { optOutEm: 'desc' },
        take: 200,
      }),
      prisma.contact.count({ where: { optOut: true } }),
    ]);
    return {
      total,
      contatos: contatos.map((c) => ({
        telefone: c.telefone,
        nome: c.nome ?? undefined,
        optOutEm: c.optOutEm ? c.optOutEm.getTime() : undefined,
        mensagem: c.optOutMensagem ?? undefined,
      })),
    };
  });

  /** Registra manualmente um pedido de saída (ex.: o cliente pediu por telefone). */
  app.post('/api/contacts/:telefone/opt-out', { preHandler: requireAuth }, async (request, reply) => {
    const telefone = normalizePhoneParam((request.params as { telefone: string }).telefone);
    if (!telefone) return reply.status(400).send({ error: 'Telefone inválido.' });
    const body = optOutBodySchema.safeParse(request.body ?? {});
    const mensagem = (body.success && body.data.motivo) || 'Registrado manualmente pela equipe';
    const now = new Date();

    await prisma.contact.upsert({
      where: { telefone },
      update: { optOut: true, optOutEm: now, optOutMensagem: mensagem },
      create: { telefone, optOut: true, optOutEm: now, optOutMensagem: mensagem },
    });
    const canceladas = await cancelOptedOutMessages(telefone);
    return { ok: true, telefone, canceladas };
  });

  /** Volta a permitir mensagens para o telefone (o cliente pediu de novo). */
  app.delete('/api/contacts/:telefone/opt-out', { preHandler: requireAdmin }, async (request, reply) => {
    const telefone = normalizePhoneParam((request.params as { telefone: string }).telefone);
    if (!telefone) return reply.status(400).send({ error: 'Telefone inválido.' });
    const res = await prisma.contact.updateMany({
      where: { telefone, optOut: true },
      data: { optOut: false, optOutEm: null, optOutMensagem: null },
    });
    if (res.count === 0) return reply.status(404).send({ error: 'Telefone não está na lista de saída.' });
    await recordAuditLog(request, { acao: 'opt_out_liberado', alvo: telefone });
    return { ok: true, telefone };
  });

  /** Clientes (um por telefone), com o último atendimento e o próximo envio agendado. */
  app.get('/api/contacts', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) return reply.status(400).send({ error: 'Filtros inválidos.' });
    const { q, etiqueta, origemCliente, page, limit } = parsed.data;
    const digits = q.replace(/\D/g, '');
    const where = {
      ...(q
        ? {
            OR: [
              { nome: { contains: q, mode: 'insensitive' as const } },
              { email: { contains: q, mode: 'insensitive' as const } },
              ...(digits ? [{ telefone: { contains: digits } }] : []),
            ],
          }
        : {}),
      ...(etiqueta ? { etiquetas: { has: etiqueta } } : {}),
      ...(origemCliente ? { origemCliente: { equals: origemCliente, mode: 'insensitive' as const } } : {}),
    };
    const [contatos, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        orderBy: { atualizadoEm: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
        include: { _count: { select: { reservas: true } } },
      }),
      prisma.contact.count({ where }),
    ]);
    const phones = contatos.map((c) => c.telefone);
    const [ultimas, pendentes] = await Promise.all([
      prisma.reserva.findMany({
        where: { telefone: { in: phones } },
        orderBy: [{ telefone: 'asc' }, { inicio: { sort: 'desc', nulls: 'last' } }, { criadaEm: 'desc' }],
        distinct: ['telefone'],
      }),
      prisma.campaignMessage.groupBy({
        by: ['telefone'],
        where: { telefone: { in: phones }, status: { in: PENDING_STATUSES } },
        _min: { agendadaPara: true },
        _count: { _all: true },
      }),
    ]);
    const ultimaBy = new Map(ultimas.map((r) => [r.telefone, r]));
    const pendenteBy = new Map(pendentes.map((p) => [p.telefone, p]));
    const admin = isAdmin(request);
    return {
      total,
      page,
      limit,
      clientes: contatos.map((c) => {
        const ultima = ultimaBy.get(c.telefone);
        const pendente = pendenteBy.get(c.telefone);
        return {
          ...serializeContact(c, admin),
          reservas: c._count.reservas,
          ultimaReserva: ultima ? serializeReserva(ultima, admin) : undefined,
          envioPendente: pendente
            ? { quantidade: pendente._count._all, proximoEm: pendente._min.agendadaPara?.getTime() }
            : undefined,
        };
      }),
    };
  });

  /** Cadastra manualmente um novo cliente pelo painel (qualquer operador autenticado). */
  app.post('/api/contacts', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = createContactSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Informe o nome e o WhatsApp do cliente.' });
    const body = parsed.data;
    const phone = validateAndNormalizePhone(body.telefone);
    if (phone.erro) return reply.status(400).send({ error: phone.erro });

    const existente = await prisma.contact.findUnique({ where: { telefone: phone.numero } });
    if (existente) {
      return reply.status(409).send({
        error: 'Já existe um cliente cadastrado com este WhatsApp.',
        telefone: phone.numero,
      });
    }

    const extras = await resolveCamposExtras({}, body.camposExtras);
    if (!extras.ok) return reply.status(400).send({ error: extras.error });

    const created = await prisma.contact.create({
      data: {
        telefone: phone.numero,
        nome: body.nome.trim(),
        email: emptyToNull(body.email) ?? null,
        documento: emptyToNull(body.documento) ?? null,
        origemCliente: emptyToNull(body.origemCliente) ?? null,
        observacoes: emptyToNull(body.observacoes) ?? null,
        etiquetas: body.etiquetas ? [...new Set(body.etiquetas)] : [],
        camposExtras: (extras.value ?? {}) as any,
      },
    });
    return reply.status(201).send({ cliente: serializeContact(created, isAdmin(request)) });
  });

  /** Ficha do cliente: cadastro, atendimentos e todas as mensagens (de todos os envios). */
  app.get('/api/contacts/:telefone', { preHandler: requireAuth }, async (request, reply) => {
    const telefone = normalizePhoneParam((request.params as { telefone: string }).telefone);
    if (!telefone) return reply.status(400).send({ error: 'Telefone inválido.' });
    const contato = await prisma.contact.findUnique({ where: { telefone } });
    if (!contato) return reply.status(404).send({ error: 'Cliente não encontrado.' });
    const [reservas, mensagens] = await Promise.all([
      prisma.reserva.findMany({
        where: { telefone },
        orderBy: [{ inicio: { sort: 'desc', nulls: 'last' } }, { criadaEm: 'desc' }],
      }),
      prisma.campaignMessage.findMany({
        where: { telefone },
        orderBy: [{ agendadaPara: { sort: 'desc', nulls: 'last' } }, { atualizado: 'desc' }],
        take: 200,
        include: { campaign: { select: { nome: true, templateNome: true } } },
      }),
    ]);
    const admin = isAdmin(request);
    return {
      cliente: serializeContact(contato, admin),
      reservas: reservas.map((r) => serializeReserva(r, admin)),
      mensagens: mensagens.map((m) => ({
        id: m.id,
        campanhaId: m.campaignId,
        campanhaNome: m.campaign.nome,
        template: m.templateNome ?? m.campaign.templateNome,
        tipo: m.tipo ?? undefined,
        nome: m.nome,
        status: m.status,
        agendadaPara: m.agendadaPara ? m.agendadaPara.getTime() : undefined,
        enviadaEm: m.enviadaEm ? m.enviadaEm.getTime() : undefined,
        resposta: m.resposta ?? undefined,
        erro: m.erroMotivo ?? undefined,
        prioridade: m.prioridade,
      })),
    };
  });

  /** Edita o cadastro. Documento já preenchido só o admin altera. */
  app.patch('/api/contacts/:telefone', { preHandler: requireAuth }, async (request, reply) => {
    const telefone = normalizePhoneParam((request.params as { telefone: string }).telefone);
    if (!telefone) return reply.status(400).send({ error: 'Telefone inválido.' });
    const parsed = updateContactSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Dados do cliente inválidos.' });
    const contato = await prisma.contact.findUnique({ where: { telefone } });
    if (!contato) return reply.status(404).send({ error: 'Cliente não encontrado.' });

    const body = parsed.data;
    if (body.documento !== undefined && contato.documento && !isAdmin(request)) {
      return reply.status(403).send({ error: 'Só um administrador altera o documento já cadastrado.' });
    }
    const extras = await resolveCamposExtras(
      contato.camposExtras as Record<string, unknown>,
      body.camposExtras
    );
    if (!extras.ok) return reply.status(400).send({ error: extras.error });

    const updated = await prisma.contact.update({
      where: { telefone },
      data: {
        nome: emptyToNull(body.nome),
        email: emptyToNull(body.email),
        documento: emptyToNull(body.documento),
        origemCliente: emptyToNull(body.origemCliente),
        observacoes: emptyToNull(body.observacoes),
        etiquetas: body.etiquetas ? [...new Set(body.etiquetas)] : undefined,
        camposExtras: extras.value as any,
      },
    });
    return { cliente: serializeContact(updated, isAdmin(request)) };
  });

  /**
   * Exclusão de dados pessoais do cliente por solicitação LGPD (só administradores).
   * - Cadastro e reservas são apagados; no histórico de envios, nome, variáveis, resposta e o
   *   próprio telefone viram um pseudônimo aleatório (sem ligação com a pessoa), mantendo só os números.
   * - Quem pediu para sair continua bloqueado: fica apenas o telefone com o opt-out (lista de
   *   supressão), senão uma lista importada depois voltaria a mandar mensagem para ele.
   */
  app.delete('/api/contacts/:telefone', { preHandler: requireAdmin }, async (request, reply) => {
    const telefone = normalizePhoneParam((request.params as { telefone: string }).telefone);
    if (!telefone) return reply.status(400).send({ error: 'Telefone inválido.' });
    const contato = await prisma.contact.findUnique({ where: { telefone } });
    if (!contato) return reply.status(404).send({ error: 'Cliente não encontrado.' });

    const pseudonimo = `removido-${randomUUID().slice(0, 8)}`;
    await prisma.$transaction([
      prisma.campaignMessage.updateMany({
        where: { telefone, status: 'na_fila' },
        data: {
          status: 'cancelado',
          erroCodigo: null,
          erroMotivo: 'Dados removidos (LGPD)',
          proximaTentativaEm: null,
        },
      }),
      prisma.campaignMessage.updateMany({
        where: { telefone },
        data: {
          telefone: pseudonimo,
          nome: 'Dados removidos (LGPD)',
          variaveis: [],
          resposta: null,
          corpoCustomizado: null,
          chaveDuplicata: null,
          conversaChatwoot: null,
          wamid: null,
        },
      }),
      ...(contato.optOut
        ? [
            prisma.reserva.deleteMany({ where: { telefone } }),
            prisma.contact.update({
              where: { telefone },
              data: {
                nome: null,
                senderId: null,
                chatwootContactId: null,
                optOutMensagem: null,
                email: null,
                documento: null,
                origemCliente: null,
                observacoes: null,
                etiquetas: [],
                camposExtras: {},
              },
            }),
          ]
        : [prisma.contact.delete({ where: { telefone } })]),
    ]);
    // A trilha de auditoria não guarda o telefone completo da pessoa que pediu a exclusão.
    await recordAuditLog(request, {
      acao: 'cliente_removido_lgpd',
      alvo: `***${telefone.slice(-4)}`,
      detalhes: { optOutMantido: contato.optOut },
    });
    return { ok: true, optOutMantido: contato.optOut };
  });

  /** Campos livres do cadastro (o admin cria; todos veem). */
  app.get('/api/contact-fields', { preHandler: requireAuth }, async () => {
    const campos = await prisma.campoCliente.findMany({ orderBy: [{ ordem: 'asc' }, { criadoEm: 'asc' }] });
    return { campos };
  });

  app.post('/api/contact-fields', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = createFieldSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Informe o nome e o tipo do campo.' });
    if (parsed.data.tipo === 'lista' && parsed.data.opcoes.length === 0) {
      return reply.status(400).send({ error: 'Campo do tipo lista precisa de opções.' });
    }
    const chave = fieldKeyFromLabel(parsed.data.rotulo);
    if (!chave || (await prisma.campoCliente.findUnique({ where: { chave } }))) {
      return reply.status(409).send({ error: 'Já existe um campo com esse nome (ou o nome é inválido).' });
    }
    const total = await prisma.campoCliente.count();
    const campo = await prisma.campoCliente.create({
      data: { chave, rotulo: parsed.data.rotulo, tipo: parsed.data.tipo, opcoes: parsed.data.opcoes, ordem: total },
    });
    return reply.status(201).send({ campo });
  });

  app.patch('/api/contact-fields/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateFieldSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Dados do campo inválidos.' });
    const existing = await prisma.campoCliente.findUnique({ where: { id } });
    if (!existing) return reply.status(404).send({ error: 'Campo não encontrado.' });
    const campo = await prisma.campoCliente.update({ where: { id }, data: parsed.data });
    return { campo };
  });

  /** Remove a definição; os valores já gravados nos clientes ficam guardados. */
  app.delete('/api/contact-fields/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = await prisma.campoCliente.findUnique({ where: { id } });
    if (!existing) return reply.status(404).send({ error: 'Campo não encontrado.' });
    await prisma.campoCliente.delete({ where: { id } });
    return { ok: true };
  });
}
