import os from 'node:os';
import { Prisma } from '@prisma/client';
import {
  CadenceType,
  cadenceIntervalMs,
  ERRO_OPT_OUT,
  interpolateMessage,
  isOptOutMessage,
  isWithinSendWindow,
  startOfDayInTimezone,
} from '@recado/shared';
import { ChannelError, channelFor, envChatwootChannel, MessageChannel } from '../channels/index.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { sendAlert } from '../services/alerts.service.js';

/**
 * Motor de envio.
 *
 * A tabela `campaign_messages` é a fila: o worker reserva a próxima mensagem pronta com
 * `FOR UPDATE SKIP LOCKED`, marca como `enviando`, envia pelo canal e grava o resultado. A
 * cadência é por canal (`whatsapp_connections.proximo_envio_em`), então dois envios no mesmo
 * canal dividem o mesmo ritmo em vez de somar. Mais de um worker rodando ao mesmo tempo é
 * seguro: a reserva é atômica.
 *
 * O envio passa pelo adaptador `MessageChannel` (mock na demo, Chatwoot em produção). Com
 * vários canais, cada um puxa da mesma fila no seu ritmo. O cliente fica com o canal que falou
 * com ele primeiro (`contacts.sender_id`), a menos que esse canal esteja fora do ar, desligado
 * ou pausado. Quem pediu para sair (`contacts.opt_out`) nunca recebe.
 */

export const DEFAULT_CONNECTION_ID = 'default';
export const MAX_TENTATIVAS = 3;
/** Espera antes da 2ª e da 3ª tentativa após erro transitório. */
export const RETRY_BACKOFF_MS = [60_000, 5 * 60_000];
/** `enviando` há mais tempo que isso vira `incerto` (processo caiu no meio do envio). */
export const STALE_SENDING_MS = 5 * 60_000;
/** Falhas seguidas no mesmo canal antes de pausá-lo (circuit breaker). */
export const CIRCUIT_BREAKER_FAILURES = 3;
export const CIRCUIT_BREAKER_PAUSE_MS = 5 * 60_000;
export const AUTH_PAUSE_MS = 10 * 60_000;

const STALE_CHECK_EVERY_MS = 60_000;
const CONNECTION_CHECK_EVERY_MS = 60_000;
const STATUS_SYNC_WINDOW_MS = 72 * 3600_000;
const HEARTBEAT_EVERY_MS = 30_000;
export type SendOutcome =
  | { resultado: 'enviado'; mensagemId: string }
  | {
      resultado: 'nova_tentativa' | 'falhou' | 'incerto' | 'numero_pausado';
      mensagemId: string;
      erro: string;
    }
  | {
      resultado:
        | 'sem_conexao'
        | 'desativado'
        | 'fora_da_janela'
        | 'aguardando_cadencia'
        | 'limite_diario'
        | 'fila_vazia';
    };

interface ClaimedMessage {
  id: string;
  campaign_id: string;
  nome: string;
  telefone: string;
  variaveis: unknown;
  tentativas: number;
  cadencia: string | null;
  template_nome: string;
  corpo_customizado: string | null;
  chatwoot_contact_id: number | null;
}

function ts(date: Date) {
  return Prisma.sql`${date.toISOString()}::timestamptz`;
}

// Todas as gravações em mensagens reservadas usam updateMany: se a campanha for excluída
// durante o envio, a gravação vira no-op em vez de derrubar o ciclo do worker.

/** Reserva atomicamente a próxima mensagem pronta e o próximo horário livre do canal. */
async function claimNextMessage(
  connectionId: string,
  cadenciaPadrao: string,
  now: Date
): Promise<ClaimedMessage | null> {
  return prisma.$transaction(async (tx) => {
    const sender = await tx.$queryRaw<Array<{ id: string }>>`
      SELECT id FROM whatsapp_connections
      WHERE id = ${connectionId}
        AND (proximo_envio_em IS NULL OR proximo_envio_em <= ${ts(now)})
      FOR UPDATE SKIP LOCKED`;
    if (sender.length === 0) return null;

    // O cliente fica com o canal dele. Outro canal só assume se o dele estiver fora do ar,
    // desligado ou pausado: limite diário cheio segura a mensagem para o dia seguinte (o limite
    // é teto de volume e custo do canal, não algo a contornar).
    const rows = await tx.$queryRaw<ClaimedMessage[]>`
      SELECT m.id, m.campaign_id, m.nome, m.telefone, m.variaveis, m.tentativas,
             c.cadencia, COALESCE(m.template_nome, c.template_nome) AS template_nome,
             CASE WHEN m.template_nome IS NOT NULL THEN m.corpo_customizado ELSE c.corpo_customizado END
               AS corpo_customizado,
             k.chatwoot_contact_id
      FROM campaign_messages m
      JOIN campaigns c ON c.id = m.campaign_id
      LEFT JOIN contacts k ON k.telefone = m.telefone
      LEFT JOIN whatsapp_connections ks ON ks.id = k.sender_id
      WHERE m.status = 'na_fila'
        AND c.pausada = false
        AND k.opt_out IS NOT TRUE
        AND (c.sender_id IS NULL OR c.sender_id = ${connectionId})
        AND (c.sender_id IS NOT NULL OR k.sender_id IS NULL OR k.sender_id = ${connectionId}
             OR ks.status <> 'CONNECTED' OR ks.ativo = false OR ks.pausa_motivo IS NOT NULL)
        AND (m.agendada_para IS NULL OR m.agendada_para <= ${ts(now)})
        AND (m.prioridade > 0 OR c.agendada_para IS NULL OR c.agendada_para <= ${ts(now)})
        AND (m.proxima_tentativa_em IS NULL OR m.proxima_tentativa_em <= ${ts(now)})
      ORDER BY m.prioridade DESC,
               COALESCE(m.proxima_tentativa_em, m.agendada_para, c.agendada_para, c.criada_em), m.id
      LIMIT 1
      FOR UPDATE OF m SKIP LOCKED`;
    if (rows.length === 0) return null;

    const row = rows[0];
    const cadence = (row.cadencia || cadenciaPadrao || 'segura') as CadenceType;
    const nextSlot = new Date(now.getTime() + cadenceIntervalMs(cadence));

    await tx.$executeRaw`
      UPDATE campaign_messages
      SET status = 'enviando', enviando_desde = ${ts(now)}, tentativas = tentativas + 1,
          proxima_tentativa_em = NULL, sender_id = ${connectionId}, atualizado = ${ts(now)}
      WHERE id = ${row.id}`;
    await tx.$executeRaw`
      UPDATE whatsapp_connections
      SET proximo_envio_em = ${ts(nextSlot)}, updated_at = ${ts(now)}
      WHERE id = ${connectionId}`;

    return { ...row, tentativas: row.tentativas + 1 };
  });
}

type FailureKind = 'ambiguo' | 'auth' | 'transitorio' | 'permanente';

export function classifySendError(err: unknown): { tipo: FailureKind; codigo: number; motivo: string } {
  if (err instanceof ChannelError) {
    const motivo = err.message;
    if (err.ambiguo) return { tipo: 'ambiguo', codigo: err.codigo, motivo };
    if (err.codigo === 401 || err.codigo === 403) return { tipo: 'auth', codigo: err.codigo, motivo };
    if (err.rede || err.codigo >= 500 || err.codigo === 429 || err.codigo === 408) {
      return { tipo: 'transitorio', codigo: err.codigo, motivo };
    }
    return { tipo: 'permanente', codigo: err.codigo, motivo };
  }
  const motivo = err instanceof Error && err.message ? err.message : 'Erro ao enviar pelo canal';
  return { tipo: 'transitorio', codigo: 500, motivo };
}

async function registerSenderFailure(connectionId: string, now: Date, pausaMs?: number, motivo?: string) {
  const conn = await prisma.whatsappConnection.update({
    where: { id: connectionId },
    data: { falhasSeguidas: { increment: 1 } },
  });

  if (pausaMs === undefined && conn.falhasSeguidas >= CIRCUIT_BREAKER_FAILURES) {
    pausaMs = CIRCUIT_BREAKER_PAUSE_MS;
    motivo = `${conn.falhasSeguidas} falhas seguidas no canal: envio pausado por ${Math.round(
      CIRCUIT_BREAKER_PAUSE_MS / 60_000
    )} min`;
  }

  if (pausaMs !== undefined) {
    const finalMotivo = motivo as string;
    await prisma.whatsappConnection.update({
      where: { id: connectionId },
      data: { proximoEnvioEm: new Date(now.getTime() + pausaMs), pausaMotivo: finalMotivo },
    });
    void sendAlert({
      evento: 'numero_pausado',
      chave: connectionId,
      titulo: `Canal ${conn.nomeCaixa || conn.numero || connectionId} pausado`,
      detalhe: finalMotivo,
      dados: {
        numero: conn.numero,
        caixa: conn.inboxId,
        retomaEm: new Date(now.getTime() + pausaMs).toISOString(),
      },
    });
    return true;
  }
  return false;
}

/**
 * Tenta enviar UMA mensagem pelo canal informado, se a cadência, a janela de horário, o limite
 * diário e a conexão permitirem.
 */
export async function sendNextMessage(
  connectionId = DEFAULT_CONNECTION_ID,
  now = new Date()
): Promise<SendOutcome> {
  const connection = await prisma.whatsappConnection.findUnique({
    where: { id: connectionId },
    select: {
      id: true,
      provider: true,
      url: true,
      accountId: true,
      inboxId: true,
      token: true,
      nomeCaixa: true,
      numero: true,
      status: true,
      ativo: true,
      cadenciaPadrao: true,
      proximoEnvioEm: true,
      limiteDiario: true,
    },
  });
  const channel = connection ? channelFor(connection) : null;
  if (!connection || connection.status !== 'CONNECTED' || !channel) {
    return { resultado: 'sem_conexao' };
  }
  if (!connection.ativo) {
    return { resultado: 'desativado' };
  }
  if (!isWithinSendWindow(now, env.sendWindow, env.sendTimezone)) {
    return { resultado: 'fora_da_janela' };
  }
  if (connection.proximoEnvioEm && connection.proximoEnvioEm.getTime() > now.getTime()) {
    return { resultado: 'aguardando_cadencia' };
  }
  const sentToday = await countSentToday(connectionId, now);
  if (connection.limiteDiario !== null && connection.limiteDiario !== undefined) {
    if (sentToday >= connection.limiteDiario) return { resultado: 'limite_diario' };
  }

  const claimed = await claimNextMessage(connectionId, connection.cadenciaPadrao, now);
  if (!claimed) return { resultado: 'fila_vazia' };

  const template = claimed.corpo_customizado
    ? null
    : await prisma.template.findUnique({ where: { nome: claimed.template_nome } });
  const body = claimed.corpo_customizado || template?.corpo || '';
  const vars = Array.isArray(claimed.variaveis) ? (claimed.variaveis as string[]) : [];
  const text = interpolateMessage(body, vars).trim();

  if (!text) {
    const motivo = `Modelo "${claimed.template_nome}" não encontrado ou sem texto`;
    await prisma.campaignMessage.updateMany({
      where: { id: claimed.id },
      data: { status: 'falhou', enviandoDesde: null, erroCodigo: 422, erroMotivo: motivo },
    });
    return { resultado: 'falhou', mensagemId: claimed.id, erro: motivo };
  }

  try {
    const result = await channel.send({
      nome: claimed.nome,
      telefone: claimed.telefone,
      texto: text,
      contactId: claimed.chatwoot_contact_id,
    });

    const sentData = {
      wamid: result.mensagemId,
      conversaChatwoot: result.conversaId,
      enviadaEm: new Date(),
      enviandoDesde: null,
      erroCodigo: null,
      erroMotivo: null,
    };
    // Só avança o status se ninguém (webhook) já tiver avançado antes.
    const advanced = await prisma.campaignMessage.updateMany({
      where: { id: claimed.id, status: { in: ['enviando', 'incerto'] } },
      data: { ...sentData, status: 'enviado' },
    });
    if (advanced.count === 0) {
      // Webhook já avançou o status, ou a campanha foi excluída durante o envio.
      await prisma.campaignMessage.updateMany({ where: { id: claimed.id }, data: sentData });
    }
    await prisma.whatsappConnection.update({
      where: { id: connectionId },
      data: { falhasSeguidas: 0, pausaMotivo: null },
    });
    // O cliente passa a falar sempre com este canal.
    const sentAt = new Date();
    await prisma.contact.upsert({
      where: { telefone: claimed.telefone },
      update: {
        nome: claimed.nome,
        senderId: connectionId,
        chatwootContactId: result.contactId,
        ultimoEnvioEm: sentAt,
      },
      create: {
        telefone: claimed.telefone,
        nome: claimed.nome,
        senderId: connectionId,
        chatwootContactId: result.contactId,
        ultimoEnvioEm: sentAt,
      },
    });
    return { resultado: 'enviado', mensagemId: claimed.id };
  } catch (err) {
    const { tipo, codigo, motivo } = classifySendError(err);

    if (tipo === 'ambiguo') {
      await prisma.campaignMessage.updateMany({
        where: { id: claimed.id },
        data: {
          status: 'incerto',
          enviandoDesde: null,
          erroCodigo: codigo,
          erroMotivo: `A conexão caiu no momento do envio: confira no canal se a mensagem saiu (${motivo})`,
        },
      });
      await registerSenderFailure(connectionId, now);
      return { resultado: 'incerto', mensagemId: claimed.id, erro: motivo };
    }

    if (tipo === 'auth') {
      // Problema do canal/token, não da mensagem: devolve para a fila sem gastar tentativa.
      await prisma.campaignMessage.updateMany({
        where: { id: claimed.id },
        data: {
          status: 'na_fila',
          enviandoDesde: null,
          tentativas: { decrement: 1 },
          erroCodigo: codigo,
          erroMotivo: motivo,
        },
      });
      await registerSenderFailure(
        connectionId,
        now,
        AUTH_PAUSE_MS,
        `O provedor recusou o token de acesso (HTTP ${codigo})`
      );
      return { resultado: 'numero_pausado', mensagemId: claimed.id, erro: motivo };
    }

    if (tipo === 'transitorio' && claimed.tentativas < MAX_TENTATIVAS) {
      const backoff = RETRY_BACKOFF_MS[Math.min(claimed.tentativas - 1, RETRY_BACKOFF_MS.length - 1)];
      await prisma.campaignMessage.updateMany({
        where: { id: claimed.id },
        data: {
          status: 'na_fila',
          enviandoDesde: null,
          proximaTentativaEm: new Date(now.getTime() + backoff),
          erroCodigo: codigo,
          erroMotivo: motivo,
        },
      });
      const paused = await registerSenderFailure(connectionId, now);
      return {
        resultado: paused ? 'numero_pausado' : 'nova_tentativa',
        mensagemId: claimed.id,
        erro: motivo,
      };
    }

    await prisma.campaignMessage.updateMany({
      where: { id: claimed.id },
      data: { status: 'falhou', enviandoDesde: null, erroCodigo: codigo, erroMotivo: motivo },
    });
    if (tipo === 'transitorio') {
      await registerSenderFailure(connectionId, now);
    } else {
      await prisma.whatsappConnection.update({
        where: { id: connectionId },
        data: { falhasSeguidas: 0 },
      });
    }
    return { resultado: 'falhou', mensagemId: claimed.id, erro: motivo };
  }
}

/** Mensagens que este canal já tirou da fila hoje (fuso de SEND_TIMEZONE). */
export async function countSentToday(connectionId: string, now = new Date()): Promise<number> {
  return prisma.campaignMessage.count({
    where: {
      senderId: connectionId,
      enviadaEm: { gte: startOfDayInTimezone(now, env.sendTimezone) },
    },
  });
}

/** Contagem agregada de envios de hoje por canal (uma única query para toda a lista). */
export async function countSentTodayBySender(ids: string[], now = new Date()): Promise<Map<string, number>> {
  const map = new Map<string, number>();
  if (ids.length === 0) return map;
  const grouped = await prisma.campaignMessage.groupBy({
    by: ['senderId'],
    where: {
      senderId: { in: ids },
      enviadaEm: { gte: startOfDayInTimezone(now, env.sendTimezone) },
    },
    _count: { _all: true },
  });
  for (const row of grouped) {
    map.set(row.senderId!, row._count._all);
  }
  return map;
}

/** Canais conectados, ligados e já livres da cadência/pausa no instante `now`. */
export async function listSendableSenders(now = new Date()) {
  return prisma.whatsappConnection.findMany({
    where: {
      status: 'CONNECTED',
      ativo: true,
      OR: [{ proximoEnvioEm: null }, { proximoEnvioEm: { lte: now } }],
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
}

/** Tira da fila as mensagens de quem pediu para não receber, com o motivo visível no painel. */
export async function cancelOptedOutMessages(telefone?: string): Promise<number> {
  return prisma.$executeRaw`
    UPDATE campaign_messages m
    SET status = 'falhou', erro_codigo = ${ERRO_OPT_OUT},
        erro_motivo = 'O cliente pediu para não receber mensagens', atualizado = now()
    FROM contacts k
    WHERE k.telefone = m.telefone AND k.opt_out = true AND m.status = 'na_fila'
      ${telefone ? Prisma.sql`AND m.telefone = ${telefone}` : Prisma.empty}`;
}

/** `enviando` esquecido (processo caiu no meio) vira `incerto` para revisão humana. */
export async function recoverStaleSending(now = new Date()): Promise<number> {
  const res = await prisma.campaignMessage.updateMany({
    where: {
      status: 'enviando',
      enviandoDesde: { lt: new Date(now.getTime() - STALE_SENDING_MS) },
    },
    data: {
      status: 'incerto',
      enviandoDesde: null,
      erroMotivo: 'O envio foi interrompido no meio: confira no canal se a mensagem saiu',
    },
  });
  return res.count;
}

/**
 * Confere no provedor se o canal continua disponível. Sem isso, o worker só descobriria a queda
 * tentando enviar, e acumularia falhas na lista.
 */
export async function monitorConnection(connectionId = DEFAULT_CONNECTION_ID, now = new Date()) {
  const conn = await prisma.whatsappConnection.findUnique({ where: { id: connectionId } });
  if (!conn || !conn.conectadoEm) return null;
  const channel = channelFor(conn);
  if (!channel) return null;

  let state: string;
  try {
    state = (await channel.describe()).state;
  } catch (err) {
    // Caixa que sumiu do provedor (404) não volta sozinha. Outros erros (provedor fora do ar)
    // não mudam o estado: o circuit breaker cuida do envio.
    if (!(err instanceof ChannelError && err.codigo === 404)) return null;
    state = 'close';
  }

  const nome = conn.nomeCaixa || conn.numero || connectionId;
  if (state === 'close' && conn.status === 'CONNECTED') {
    await prisma.whatsappConnection.update({
      where: { id: connectionId },
      data: {
        status: 'DISCONNECTED',
        pausaMotivo: 'O provedor informou que o canal não está disponível: confira a caixa no Chatwoot',
        verificadoEm: now,
      },
    });
    void sendAlert({
      evento: 'numero_desconectado',
      chave: connectionId,
      titulo: `Canal ${nome} indisponível`,
      detalhe: 'O provedor informou que o canal não está disponível. O envio por ele parou até a caixa voltar.',
      dados: { numero: conn.numero, caixa: conn.inboxId },
    });
    return 'DISCONNECTED';
  }
  if (state === 'open' && conn.status !== 'CONNECTED') {
    await prisma.whatsappConnection.update({
      where: { id: connectionId },
      data: { status: 'CONNECTED', pausaMotivo: null, verificadoEm: now },
    });
    void sendAlert({
      evento: 'numero_reconectado',
      chave: connectionId,
      titulo: `Canal ${nome} voltou`,
      detalhe: 'O canal está disponível de novo e o envio foi retomado.',
      dados: { numero: conn.numero, caixa: conn.inboxId },
    });
    return 'CONNECTED';
  }
  await prisma.whatsappConnection.update({ where: { id: connectionId }, data: { verificadoEm: now } });
  return conn.status;
}

/** Executa funções assíncronas com concorrência máxima controlada. */
async function runWithConcurrency<T>(items: T[], limit: number, fn: (item: T) => Promise<void>) {
  let index = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = items[index++];
      await fn(current);
    }
  });
  await Promise.all(workers);
}

/** Um ciclo do worker: no máximo uma mensagem por canal, com os canais em paralelo. */
export async function runDispatchCycle(now = new Date()) {
  const senders = await listSendableSenders(now);
  const results = await Promise.allSettled(senders.map((s) => sendNextMessage(s.id, now)));
  const envios: Record<string, SendOutcome | { resultado: 'erro'; erro: string }> = {};
  results.forEach((r, idx) => {
    envios[senders[idx].id] =
      r.status === 'fulfilled'
        ? r.value
        : { resultado: 'erro', erro: r.reason instanceof Error ? r.reason.message : String(r.reason) };
  });
  return { envios };
}

/** Confere no provedor todos os canais que já foram conectados alguma vez (até 5 em paralelo). */
export async function monitorAllConnections(now = new Date()) {
  const monitored = await prisma.whatsappConnection.findMany({
    where: { conectadoEm: { not: null } },
    select: { id: true },
  });
  await runWithConcurrency(monitored, 5, async (conn) => {
    await monitorConnection(conn.id, now);
  });
  return monitored.length;
}

const SYNC_TRANSITIONS: Record<string, { para: string; de: string[] }> = {
  sent: { para: 'enviado', de: ['incerto'] },
  delivered: { para: 'entregue', de: ['incerto', 'enviado'] },
  read: { para: 'lido', de: ['incerto', 'enviado', 'entregue'] },
  failed: { para: 'falhou', de: ['incerto', 'enviado'] },
};

/**
 * Sincroniza entregas, leituras e respostas direto no provedor do canal para mensagens já
 * enviadas. Recupera eventos perdidos antes do webhook existir, durante deploys ou quando o
 * Chatwoot não inclui `status` em webhooks de mensagens mais antigas da conversa. No canal
 * mock é por aqui que a demo avança (não há webhook).
 */
export async function syncDispatchedMessages(opts?: {
  campaignId?: string;
  limit?: number;
  now?: Date;
}): Promise<{ verificadas: number; atualizadas: number }> {
  const now = opts?.now ?? new Date();
  const candidates = await prisma.campaignMessage.findMany({
    where: {
      conversaChatwoot: { not: null },
      status: { in: ['enviado', 'entregue', 'incerto'] },
      ...(opts?.campaignId
        ? { campaignId: opts.campaignId }
        : { enviadaEm: { gte: new Date(now.getTime() - STATUS_SYNC_WINDOW_MS) } }),
    },
    orderBy: { atualizado: 'asc' },
    take: opts?.limit ?? (opts?.campaignId ? 200 : 30),
  });
  if (candidates.length === 0) return { verificadas: 0, atualizadas: 0 };

  const connections = await prisma.whatsappConnection.findMany();
  const connById = new Map(connections.map((c) => [c.id, c]));
  const defaultConn = connById.get(DEFAULT_CONNECTION_ID);

  // Agrupa por conversa para consultar cada conversa no provedor uma única vez.
  const byConv = new Map<number, typeof candidates>();
  for (const m of candidates) {
    const cid = m.conversaChatwoot!;
    const list = byConv.get(cid);
    if (list) list.push(m);
    else byConv.set(cid, [m]);
  }

  let verificadas = 0;
  let atualizadas = 0;
  const unchangedIds: string[] = [];

  await runWithConcurrency([...byConv.entries()], 5, async ([conversaId, msgs]) => {
    const conn = (msgs[0].senderId ? connById.get(msgs[0].senderId) : undefined) ?? defaultConn;
    const channel: MessageChannel | null = conn ? channelFor(conn) : envChatwootChannel();
    if (!channel) return;

    let remoteMsgs;
    try {
      remoteMsgs = await channel.conversationMessages(conversaId);
    } catch {
      return;
    }

    for (const m of msgs) {
      verificadas++;
      const sentEpochSec = m.enviadaEm ? Math.floor(m.enviadaEm.getTime() / 1000) - 60 : 0;
      const incoming = remoteMsgs
        .filter((rm) => rm.messageType === 'incoming' && rm.content && rm.createdAt >= sentEpochSec)
        .sort((a, b) => b.createdAt - a.createdAt)[0];

      if (incoming) {
        await prisma.campaignMessage.updateMany({
          where: { id: m.id, status: { in: ['enviado', 'entregue', 'lido', 'incerto'] } },
          data: { status: 'respondido', resposta: incoming.content.slice(0, 4000), erroMotivo: null, atualizado: now },
        });
        const optOut = isOptOutMessage(incoming.content);
        await prisma.contact.upsert({
          where: { telefone: m.telefone },
          update: {
            ultimaRespostaEm: now,
            ...(optOut ? { optOut: true, optOutEm: now, optOutMensagem: incoming.content.slice(0, 500) } : {}),
          },
          create: {
            telefone: m.telefone,
            nome: m.nome,
            ultimaRespostaEm: now,
            ...(optOut ? { optOut: true, optOutEm: now, optOutMensagem: incoming.content.slice(0, 500) } : {}),
          },
        });
        if (optOut) await cancelOptedOutMessages(m.telefone);
        atualizadas++;
        continue;
      }

      const cwId = m.wamid ? Number(m.wamid.split('-').pop()) : 0;
      const outgoing = cwId ? remoteMsgs.find((rm) => rm.id === cwId) : undefined;
      const transition = outgoing?.status ? SYNC_TRANSITIONS[outgoing.status] : undefined;

      if (transition && transition.de.includes(m.status)) {
        await prisma.campaignMessage.updateMany({
          where: { id: m.id, status: { in: transition.de } },
          data: {
            status: transition.para,
            ...(transition.para === 'falhou'
              ? { erroMotivo: outgoing?.externalError || 'Falha reportada pelo provedor' }
              : { erroMotivo: null }),
            atualizado: now,
          },
        });
        atualizadas++;
      } else {
        unchangedIds.push(m.id);
      }
    }
  });

  if (unchangedIds.length > 0) {
    // Marca em lote como recém-verificada para a fila rotacionar em 1 única query.
    await prisma.campaignMessage.updateMany({
      where: { id: { in: unchangedIds } },
      data: { atualizado: now },
    });
  }

  return { verificadas, atualizadas };
}

// ---------------------------------------------------------------------------
// Laço do worker
// ---------------------------------------------------------------------------

let running = false;
let timer: NodeJS.Timeout | null = null;
let cycleInFlight: Promise<void> | null = null;
let maintenanceInFlight: Promise<void> | null = null;
let rerunRequested = false;
let lastCycleAt: number | null = null;
let lastError: string | null = null;
const lastRun = { stale: 0, connection: 0, sync: 0, heartbeat: 0 };

async function writeHeartbeat(now: Date) {
  await prisma.workerHeartbeat.upsert({
    where: { id: 'dispatch' },
    update: { batidaEm: now, info: { pid: process.pid, host: os.hostname(), role: env.appRole } },
    create: {
      id: 'dispatch',
      batidaEm: now,
      info: { pid: process.pid, host: os.hostname(), role: env.appRole },
    },
  });
}

/** Zera a agenda da manutenção (o próximo tick confere conexões e sincroniza status). */
export function resetMaintenanceSchedule() {
  lastRun.connection = 0;
  lastRun.sync = 0;
}

/**
 * Envia, sem esperar, a manutenção que fala com o provedor (monitorar canais e sincronizar
 * status). Só uma por vez; devolve a que está em andamento ou null se nada estava na hora.
 */
export function triggerBackgroundMaintenance(now: Date, t = now.getTime()): Promise<void> | null {
  if (maintenanceInFlight) return maintenanceInFlight;
  const needConnection = t - lastRun.connection >= CONNECTION_CHECK_EVERY_MS;
  const needSync = t - lastRun.sync >= env.statusSyncEveryMs;
  if (!needConnection && !needSync) return null;
  if (needConnection) lastRun.connection = t;
  if (needSync) lastRun.sync = t;

  maintenanceInFlight = (async () => {
    if (needConnection) await monitorAllConnections(now);
    if (needSync) await syncDispatchedMessages({ now });
  })()
    .catch((err: unknown) => {
      console.warn('[Dispatch] manutenção em segundo plano falhou:', err instanceof Error ? err.message : String(err));
    })
    .finally(() => {
      maintenanceInFlight = null;
    });
  return maintenanceInFlight;
}

async function engineTick() {
  const now = new Date();
  const t = now.getTime();

  if (t - lastRun.heartbeat >= HEARTBEAT_EVERY_MS) {
    lastRun.heartbeat = t;
    await writeHeartbeat(now);
  }
  if (t - lastRun.stale >= STALE_CHECK_EVERY_MS) {
    lastRun.stale = t;
    const recovered = await recoverStaleSending(now);
    if (recovered > 0) {
      void sendAlert({
        evento: 'envios_incertos',
        titulo: `${recovered} envio(s) sem confirmação`,
        detalhe:
          'O envio foi interrompido no meio (queda do worker ou do provedor). Confira no painel, filtro "Verificar", antes de reenviar.',
      });
    }
  }

  // Consultas periódicas ao provedor rodam desacopladas para nunca travar o laço de envio.
  triggerBackgroundMaintenance(now, t);

  await runDispatchCycle(now);
  lastCycleAt = Date.now();
  lastError = null;
}

async function loop() {
  timer = null;
  cycleInFlight = engineTick().catch((err: unknown) => {
    lastError = err instanceof Error ? err.message : String(err);
    console.warn('[Dispatch] ciclo falhou:', lastError);
  });
  await cycleInFlight;
  cycleInFlight = null;
  if (!running) return;
  const delay = rerunRequested ? 0 : env.dispatchTickMs;
  rerunRequested = false;
  timer = setTimeout(loop, delay);
}

export function startDispatchEngine() {
  if (running) return;
  running = true;
  lastRun.stale = 0;
  resetMaintenanceSchedule();
  lastRun.heartbeat = 0;
  console.log(
    `[Dispatch] worker iniciado (ciclo ${env.dispatchTickMs}ms, janela ${
      env.sendWindow ? `${env.sendWindow.inicio}-${env.sendWindow.fim}` : '24h'
    } ${env.sendTimezone}).`
  );
  void loop();
}

export async function stopDispatchEngine() {
  running = false;
  if (timer) {
    clearTimeout(timer);
    timer = null;
  }
  if (cycleInFlight) await cycleInFlight;
  if (maintenanceInFlight) await maintenanceInFlight;
}

/** Pede um ciclo imediato (ex.: envio criado). Só tem efeito se o worker roda neste processo. */
export function notifyDispatch() {
  if (!running) return;
  if (cycleInFlight) {
    rerunRequested = true;
    return;
  }
  clearTimeout(timer!);
  timer = setTimeout(loop, 0);
}

export function getDispatchEngineStatus() {
  return {
    rodando: running,
    ultimoCicloEm: lastCycleAt,
    ultimoErro: lastError,
    saudavel: running && lastCycleAt !== null && Date.now() - lastCycleAt < 60_000,
  };
}
