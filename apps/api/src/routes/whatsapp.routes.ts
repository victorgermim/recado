import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { decryptSecret, encryptSecret } from '../config/crypto.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware.js';
import { recordAuditLog } from '../services/audit.service.js';
import { buildChatwootWebhookUrl } from '../services/webhook-url.js';
import {
  assertChatwootDestination,
  ensureChatwootWebhook,
  getChatwootInboxDetails,
  listChatwootInboxes,
  resolveChatwootHttpError,
} from '../services/chatwoot.service.js';
import { DEFAULT_CONNECTION_ID } from '../workers/dispatch.worker.js';

/**
 * Canal principal (`whatsapp_connections.id = 'default'`): ligar uma caixa de API do Chatwoot,
 * usar o canal de demonstração (mock) ou desligar. Os canais extras ficam em senders.routes.ts.
 */

const cadenceSchema = z.enum(['rapida', 'segura', 'conservadora']);

const chatwootSchema = z.object({
  url: z.string().url(),
  accountId: z.string().min(1),
  inboxId: z.string().min(1),
  token: z.string().optional(),
  cadenciaPadrao: cadenceSchema.default('segura'),
});

const inboxesQuerySchema = z.object({
  url: z.string().url().optional(),
  accountId: z.string().optional(),
  token: z.string().optional(),
});

const mockSchema = z.object({ cadenciaPadrao: cadenceSchema.default('segura') });

/** Nome e número do canal de demonstração (dados fictícios). */
export const MOCK_CHANNEL_NAME = 'Recepção · Pousada Exemplo';
export const MOCK_CHANNEL_NUMBER = '+55 11 90000-0000';

function sameOriginUrl(a: string, b: string): boolean {
  try {
    return new URL(a.trim()).origin === new URL(b.trim()).origin;
  } catch {
    return false;
  }
}

function serializeConnection(conn: any) {
  if (!conn || conn.status !== 'CONNECTED') {
    return null;
  }
  return {
    provider: conn.provider,
    url: conn.provider === 'mock' ? null : conn.url,
    accountId: conn.accountId,
    inboxId: conn.inboxId,
    cadenciaPadrao: conn.cadenciaPadrao,
    nomeCaixa: conn.nomeCaixa,
    numero: conn.numero,
    conectadoEm: conn.conectadoEm ? conn.conectadoEm.getTime() : Date.now(),
    pausaMotivo: conn.pausaMotivo ?? undefined,
    proximoEnvioEm: conn.proximoEnvioEm ? conn.proximoEnvioEm.getTime() : undefined,
  };
}

/** Dados do Chatwoot salvos (só se o canal principal for do Chatwoot) com o .env como reserva. */
function resolveChatwootConfig(conn: any, override?: Partial<z.infer<typeof chatwootSchema>>) {
  const saved = conn?.provider === 'chatwoot' ? conn : null;
  const savedUrl = (saved?.url || env.chatwootUrl).trim();
  const targetUrl = (override?.url || savedUrl).trim();
  const savedToken = (decryptSecret(saved?.token) || env.chatwootApiToken).trim();
  // Nunca envia o token salvo para uma origem diferente sem que o admin informe um token novo.
  const allowSavedToken = !override?.url || sameOriginUrl(targetUrl, savedUrl);
  return {
    url: targetUrl,
    accountId: (override?.accountId || saved?.accountId || env.chatwootAccountId).trim(),
    inboxId: (override?.inboxId || saved?.inboxId || env.chatwootInboxId).trim(),
    token: override?.token?.trim() || (allowSavedToken ? savedToken : ''),
    cadenciaPadrao: (override?.cadenciaPadrao || conn?.cadenciaPadrao || 'segura') as
      | 'rapida'
      | 'segura'
      | 'conservadora',
  };
}

async function upsertDefaultConnection(data: {
  provider: 'mock' | 'chatwoot';
  url: string;
  accountId: string;
  inboxId: string;
  token: string;
  cadenciaPadrao: string;
  nomeCaixa: string;
  numero: string;
  status: string;
  conectadoEm: Date | null;
  pausaMotivo?: string | null;
}) {
  const { token, ...rest } = data;
  const fields = { ...rest, token: encryptSecret(token), pausaMotivo: data.pausaMotivo ?? null };
  return prisma.whatsappConnection.upsert({
    where: { id: DEFAULT_CONNECTION_ID },
    update: fields,
    create: { id: DEFAULT_CONNECTION_ID, ...fields },
  });
}

export async function whatsappRoutes(app: FastifyInstance) {
  /**
   * Estado do canal principal, lido do banco. Quem confere o provedor é o worker
   * (monitorAllConnections, a cada minuto): o painel não faz uma chamada HTTP por aba a cada poll.
   */
  app.get('/api/whatsapp/status', { preHandler: requireAuth }, async () => {
    const conn = await prisma.whatsappConnection.findUnique({ where: { id: DEFAULT_CONNECTION_ID } });
    const resolved = resolveChatwootConfig(conn);
    return {
      canal: serializeConnection(conn),
      config: {
        url: resolved.url,
        accountId: resolved.accountId,
        inboxId: resolved.inboxId,
        cadenciaPadrao: resolved.cadenciaPadrao,
        hasToken: Boolean(resolved.token),
      },
      pausaMotivo: conn?.pausaMotivo ?? null,
      // Avisos de todos os canais (principal e extras) para o banner do painel.
      pausas: (
        await prisma.whatsappConnection.findMany({
          where: { pausaMotivo: { not: null } },
          select: { id: true, nomeCaixa: true, inboxId: true, pausaMotivo: true },
        })
      ).map((p) => ({
        id: p.id,
        nome: p.nomeCaixa || `Caixa #${p.inboxId}`,
        motivo: p.pausaMotivo as string,
      })),
    };
  });

  app.post('/api/whatsapp/chatwoot/inboxes', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = inboxesQuerySchema.safeParse(request.body ?? {});
    const conn = await prisma.whatsappConnection.findUnique({ where: { id: DEFAULT_CONNECTION_ID } });
    const override = parsed.success ? parsed.data : {};
    const resolved = resolveChatwootConfig(conn, override);

    try {
      if (override.url) await assertChatwootDestination(resolved.url);
      const inboxes = await listChatwootInboxes(resolved.url, resolved.accountId, resolved.token);
      return { inboxes };
    } catch (err) {
      const { status, error } = resolveChatwootHttpError(
        err,
        'Não foi possível listar as caixas do Chatwoot.'
      );
      return reply.status(status).send({ error });
    }
  });

  /** Liga o canal principal a uma caixa de API do Chatwoot (valida antes de salvar). */
  app.post('/api/whatsapp/chatwoot/test', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = chatwootSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Preencha URL, Conta e ID da Caixa válidos.' });
    }

    const conn = await prisma.whatsappConnection.findUnique({ where: { id: DEFAULT_CONNECTION_ID } });
    const resolved = resolveChatwootConfig(conn, parsed.data);

    if (!resolved.token) {
      return reply.status(400).send({ error: 'Informe a chave de acesso (api_access_token) do Chatwoot.' });
    }

    try {
      await assertChatwootDestination(resolved.url);
      const info = await getChatwootInboxDetails(resolved);
      const disponivel = !info.reautorizar;

      const saved = await upsertDefaultConnection({
        provider: 'chatwoot',
        url: resolved.url,
        accountId: resolved.accountId,
        inboxId: resolved.inboxId,
        token: resolved.token,
        cadenciaPadrao: resolved.cadenciaPadrao,
        nomeCaixa: info.nomeCaixa,
        numero: info.numero,
        status: disponivel ? 'CONNECTED' : 'DISCONNECTED',
        conectadoEm: disponivel ? new Date() : null,
        pausaMotivo: disponivel ? null : 'O Chatwoot pede nova autorização desta caixa.',
      });
      await recordAuditLog(request, {
        acao: 'chatwoot_configurado',
        alvo: `${resolved.url} (caixa #${resolved.inboxId})`,
      });

      return {
        canal: serializeConnection(saved),
        disponivel,
        nomeCaixa: info.nomeCaixa,
      };
    } catch (err) {
      const { status, error } = resolveChatwootHttpError(err, 'Não foi possível validar a caixa do Chatwoot.');
      return reply.status(status).send({ error });
    }
  });

  /** Canal de demonstração: o worker envia de verdade pela fila, mas nada sai da máquina. */
  app.post('/api/whatsapp/mock', { preHandler: requireAdmin }, async (request, reply) => {
    if (!env.demoMode) {
      return reply.status(403).send({ error: 'O canal de demonstração só existe com DEMO_MODE ligado.' });
    }
    const parsed = mockSchema.safeParse(request.body ?? {});
    const saved = await upsertDefaultConnection({
      provider: 'mock',
      url: '',
      accountId: '',
      inboxId: 'mock',
      token: '',
      cadenciaPadrao: parsed.success ? parsed.data.cadenciaPadrao : 'segura',
      nomeCaixa: MOCK_CHANNEL_NAME,
      numero: MOCK_CHANNEL_NUMBER,
      status: 'CONNECTED',
      conectadoEm: new Date(),
    });
    return { canal: serializeConnection(saved) };
  });

  /**
   * Cadastra (ou atualiza) o webhook do sistema na conta do Chatwoot. A URL é montada aqui
   * (PUBLIC_API_URL + segredo): o corpo da requisição não escolhe o destino.
   */
  app.post('/api/whatsapp/chatwoot/webhook', { preHandler: requireAdmin }, async (request, reply) => {
    const conn = await prisma.whatsappConnection.findUnique({ where: { id: DEFAULT_CONNECTION_ID } });
    const resolved = resolveChatwootConfig(conn);
    if (!resolved.token) {
      return reply.status(400).send({ error: 'Configure primeiro a chave de acesso do Chatwoot.' });
    }
    const webhookUrl = buildChatwootWebhookUrl(request);
    if (env.isProduction && !webhookUrl.startsWith('https://')) {
      return reply.status(400).send({
        error: 'Defina PUBLIC_API_URL com o endereço HTTPS público da API para cadastrar o webhook.',
      });
    }
    try {
      const result = await ensureChatwootWebhook(resolved, webhookUrl);
      await recordAuditLog(request, { acao: 'chatwoot_webhook_registrado', alvo: resolved.url });
      return result;
    } catch (err) {
      const { status, error } = resolveChatwootHttpError(err, 'Não foi possível registrar o webhook no Chatwoot.');
      return reply.status(status).send({ error });
    }
  });

  /** URL completa do webhook (com o segredo), só quando o admin pede para copiar. Fica na auditoria. */
  app.get('/api/whatsapp/chatwoot/webhook-url', { preHandler: requireAdmin }, async (request) => {
    await recordAuditLog(request, { acao: 'webhook_url_copiada' });
    return { url: buildChatwootWebhookUrl(request) };
  });

  /** Desliga o canal principal. Ele não volta sozinho: só pelo painel (validar ou demonstração). */
  app.delete('/api/whatsapp/canal', { preHandler: requireAdmin }, async (request) => {
    await prisma.whatsappConnection.updateMany({
      where: { id: DEFAULT_CONNECTION_ID },
      data: { status: 'DISCONNECTED', conectadoEm: null },
    });
    await recordAuditLog(request, { acao: 'canal_desconectado' });
    return { ok: true };
  });
}
