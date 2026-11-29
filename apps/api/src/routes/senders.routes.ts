import { randomUUID } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { channelFor } from '../channels/index.js';
import { decryptSecret, encryptSecret } from '../config/crypto.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { recordAuditLog } from '../services/audit.service.js';
import {
  ChatwootConfig,
  getChatwootInboxDetails,
  resolveChatwootHttpError,
} from '../services/chatwoot.service.js';
import {
  countSentToday,
  countSentTodayBySender,
  DEFAULT_CONNECTION_ID,
  notifyDispatch,
} from '../workers/dispatch.worker.js';

/**
 * Canais de envio: o principal (whatsapp.routes.ts) e os extras, cada um uma caixa de API do
 * Chatwoot (ou mock, na demo). Todos puxam da mesma fila, cada um no seu ritmo e limite diário.
 */

const refreshLimiter = createRateLimiter({ scope: 'sender-refresh', max: 30, windowMs: 60_000 });

const cadenceSchema = z.enum(['rapida', 'segura', 'conservadora']);

const createSenderSchema = z.object({
  inboxId: z.string().trim().min(1),
  cadenciaPadrao: cadenceSchema.default('segura'),
  limiteDiario: z.number().int().min(1).max(100_000).nullable().optional(),
});

const updateSenderSchema = z.object({
  ativo: z.boolean().optional(),
  cadenciaPadrao: cadenceSchema.optional(),
  limiteDiario: z.number().int().min(1).max(100_000).nullable().optional(),
  /** Tira a pausa automática (falhas seguidas / token) e libera o próximo envio já. */
  retomar: z.boolean().optional(),
});

/** URL, conta e token do Chatwoot compartilhados por todos os canais (do principal ou do .env). */
async function baseChatwootConfig(): Promise<Omit<ChatwootConfig, 'inboxId'>> {
  const principal = await prisma.whatsappConnection.findUnique({ where: { id: DEFAULT_CONNECTION_ID } });
  const saved = principal?.provider === 'chatwoot' ? principal : null;
  return {
    url: (saved?.url || env.chatwootUrl).trim(),
    accountId: (saved?.accountId || env.chatwootAccountId).trim(),
    token: (decryptSecret(saved?.token) || env.chatwootApiToken).trim(),
  };
}

function formatSenderPayload(conn: any, enviadasHoje: number) {
  return {
    id: conn.id,
    principal: conn.id === DEFAULT_CONNECTION_ID,
    provider: conn.provider,
    nomeCaixa: conn.nomeCaixa ?? `Caixa #${conn.inboxId}`,
    numero: conn.numero ?? null,
    inboxId: conn.inboxId,
    status: conn.status,
    ativo: conn.ativo,
    cadenciaPadrao: conn.cadenciaPadrao,
    limiteDiario: conn.limiteDiario ?? null,
    enviadasHoje,
    pausaMotivo: conn.pausaMotivo ?? null,
    proximoEnvioEm: conn.proximoEnvioEm ? conn.proximoEnvioEm.getTime() : null,
    contatos: conn._count.contatos,
  };
}

async function serializeSender(conn: any, now = new Date()) {
  return formatSenderPayload(conn, await countSentToday(conn.id, now));
}

export async function sendersRoutes(app: FastifyInstance) {
  app.get('/api/senders', { preHandler: requireAuth }, async () => {
    const conns = await prisma.whatsappConnection.findMany({
      orderBy: { createdAt: 'asc' },
      include: { _count: { select: { contatos: true } } },
    });
    const sentMap = await countSentTodayBySender(
      conns.map((c) => c.id),
      new Date()
    );
    return { numeros: conns.map((c) => formatSenderPayload(c, sentMap.get(c.id) ?? 0)) };
  });

  /** Vincula uma caixa de API que já existe no Chatwoot como canal extra. */
  app.post('/api/senders', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = createSenderSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Informe a caixa do Chatwoot (inbox) do novo canal.' });
    }
    const base = await baseChatwootConfig();
    if (!base.url || !base.token) {
      return reply.status(400).send({
        error: 'Configure primeiro o Chatwoot (URL e chave de acesso) no canal principal.',
      });
    }

    const existing = await prisma.whatsappConnection.findFirst({
      where: { inboxId: parsed.data.inboxId, url: base.url, accountId: base.accountId },
    });
    if (existing) {
      return reply.status(409).send({ error: 'Esta caixa do Chatwoot já está cadastrada como canal.' });
    }

    let details;
    try {
      details = await getChatwootInboxDetails({ ...base, inboxId: parsed.data.inboxId });
    } catch (err) {
      const { status, error } = resolveChatwootHttpError(err, 'Não foi possível validar a caixa no Chatwoot.');
      return reply.status(status).send({ error });
    }

    const connected = !details.reautorizar;
    const created = await prisma.whatsappConnection.create({
      data: {
        id: `num-${randomUUID()}`,
        provider: 'chatwoot',
        url: base.url,
        accountId: base.accountId,
        inboxId: parsed.data.inboxId,
        token: encryptSecret(base.token),
        cadenciaPadrao: parsed.data.cadenciaPadrao,
        limiteDiario: parsed.data.limiteDiario ?? null,
        nomeCaixa: details.nomeCaixa,
        numero: details.numero || null,
        status: connected ? 'CONNECTED' : 'DISCONNECTED',
        conectadoEm: connected ? new Date() : null,
        pausaMotivo: connected ? null : 'O Chatwoot pede nova autorização desta caixa.',
      },
      include: { _count: { select: { contatos: true } } },
    });

    if (connected) notifyDispatch();
    await recordAuditLog(request, { acao: 'canal_adicionado', alvo: `caixa #${parsed.data.inboxId}` });
    return reply.status(201).send({ numero: await serializeSender(created) });
  });

  app.patch('/api/senders/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateSenderSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados do canal inválidos.' });
    }
    const existing = await prisma.whatsappConnection.findUnique({ where: { id } });
    if (!existing) return reply.status(404).send({ error: 'Canal não encontrado.' });

    const { retomar, ...rest } = parsed.data;
    const updated = await prisma.whatsappConnection.update({
      where: { id },
      data: {
        ...rest,
        ...(retomar ? { proximoEnvioEm: null, pausaMotivo: null, falhasSeguidas: 0 } : {}),
      },
      include: { _count: { select: { contatos: true } } },
    });
    notifyDispatch();
    return { numero: await serializeSender(updated) };
  });

  /** Confere o canal no provedor agora (sem esperar a verificação do worker, que é a cada minuto). */
  app.post('/api/senders/:id/refresh', { preHandler: [requireAuth, refreshLimiter] }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const conn = await prisma.whatsappConnection.findUnique({ where: { id } });
    if (!conn) return reply.status(404).send({ error: 'Canal não encontrado.' });
    const channel = channelFor(conn);
    if (!channel) {
      return reply.status(400).send({ error: 'Este canal está sem chave de acesso do Chatwoot.' });
    }
    try {
      const info = await channel.describe();
      const isOpen = info.state === 'open';
      const updated = await prisma.whatsappConnection.update({
        where: { id },
        data: {
          nomeCaixa: info.nomeCaixa,
          numero: info.numero || conn.numero,
          status: isOpen ? 'CONNECTED' : 'DISCONNECTED',
          conectadoEm: isOpen ? conn.conectadoEm ?? new Date() : conn.conectadoEm,
          pausaMotivo: isOpen ? null : 'O Chatwoot pede nova autorização desta caixa.',
          verificadoEm: new Date(),
        },
        include: { _count: { select: { contatos: true } } },
      });
      if (isOpen && conn.status !== 'CONNECTED') notifyDispatch();
      return { numero: await serializeSender(updated) };
    } catch (err) {
      const { status, error } = resolveChatwootHttpError(err, 'Não foi possível consultar a caixa no Chatwoot.');
      return reply.status(status).send({ error });
    }
  });

  app.delete('/api/senders/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (id === DEFAULT_CONNECTION_ID) {
      return reply.status(400).send({ error: 'O canal principal é desligado pela tela de canais.' });
    }
    const existing = await prisma.whatsappConnection.findUnique({ where: { id } });
    if (!existing) return reply.status(404).send({ error: 'Canal não encontrado.' });
    await prisma.whatsappConnection.delete({ where: { id } });
    await recordAuditLog(request, { acao: 'numero_removido', alvo: existing.numero ?? existing.inboxId });
    return { ok: true };
  });
}
