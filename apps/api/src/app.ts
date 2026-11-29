import Fastify from 'fastify';
import cors from '@fastify/cors';
import multipart from '@fastify/multipart';
import { prisma } from './config/prisma.js';
import { authRoutes } from './routes/auth.routes.js';
import { usersRoutes } from './routes/users.routes.js';
import { whatsappRoutes } from './routes/whatsapp.routes.js';
import { templatesRoutes } from './routes/templates.routes.js';
import { automationsRoutes } from './routes/automations.routes.js';
import { campaignsRoutes } from './routes/campaigns.routes.js';
import { uploadsRoutes } from './routes/uploads.routes.js';
import { webhooksRoutes } from './routes/webhooks.routes.js';
import { sendersRoutes } from './routes/senders.routes.js';
import { contactsRoutes } from './routes/contacts.routes.js';
import { configRoutes } from './routes/config.routes.js';
import { importsRoutes } from './routes/imports.routes.js';
import { messagesRoutes } from './routes/messages.routes.js';
import { env } from './config/env.js';
import { peekAuthUserId } from './middleware/auth.middleware.js';
import { consumeRateLimit } from './middleware/rate-limit.js';
import { getDispatchEngineStatus } from './workers/dispatch.worker.js';

const WORKER_STALE_MS = 2 * 60_000;
export const GLOBAL_RATE_LIMIT_MAX = 600;
export const GLOBAL_RATE_LIMIT_WINDOW_MS = 60_000;

/** Estado do worker de envio visto pelo banco (funciona mesmo com o worker em outro container). */
export async function getWorkerHealth() {
  const beat = await prisma.workerHeartbeat.findUnique({ where: { id: 'dispatch' } });
  const ultimaBatida = beat?.batidaEm ?? null;
  return {
    ultimaBatida: ultimaBatida ? ultimaBatida.toISOString() : null,
    ativo: Boolean(ultimaBatida && Date.now() - ultimaBatida.getTime() < WORKER_STALE_MS),
    nesteProcesso: getDispatchEngineStatus(),
  };
}

/**
 * Fora do limite global: preflight do CORS (não chega a nenhuma rota), healthcheck (já tem
 * cache) e webhook do Chatwoot (tem limite próprio e vem sempre do mesmo servidor).
 */
export function countsForGlobalRateLimit(method: string, url: string): boolean {
  if (method === 'OPTIONS') return false;
  const path = url.split('?')[0];
  return path !== '/api/health' && !path.startsWith('/api/webhooks/');
}

let healthInFlight: Promise<Record<string, unknown>> | null = null;
let healthCache: { expiresAt: number; payload: Record<string, unknown> } | null = null;

export function resetHealthCache() {
  healthCache = null;
  healthInFlight = null;
}

async function resolveHealthPayload(): Promise<Record<string, unknown>> {
  const now = Date.now();
  if (healthCache && now < healthCache.expiresAt) {
    return healthCache.payload;
  }
  if (!healthInFlight) {
    healthInFlight = (async () => {
      await prisma.$queryRaw`SELECT 1`;
      const payload = {
        status: 'ok',
        service: 'recado-api',
        role: env.appRole,
        demoMode: env.demoMode,
        worker: await getWorkerHealth(),
        timestamp: new Date().toISOString(),
      };
      if (env.healthCacheMs > 0) {
        healthCache = { expiresAt: Date.now() + env.healthCacheMs, payload };
      }
      return payload;
    })().finally(() => {
      healthInFlight = null;
    });
  }
  return healthInFlight;
}

/** Tira segredos da URL antes de ir para o log (o webhook do Chatwoot manda ?secret=...). */
export function redactUrl(url: string): string {
  return url.replace(/([?&](?:secret|token|api_access_token)=)[^&#]*/gi, '$1[oculto]');
}

/** O que vai para o log de cada requisição: sem query de segredo e com o IP já resolvido. */
export function serializeRequestForLog(req: { method?: string; url?: string; ip?: string }) {
  return { method: req.method, url: redactUrl(String(req.url ?? '')), remoteAddress: req.ip };
}

/** Número de saltos vira função (a tipagem do Fastify não aceita número, o proxy-addr aceita). */
export function resolveTrustProxy(value: false | number | string) {
  if (typeof value === 'number') return (_address: string, hop: number) => hop < value;
  return value;
}

export async function buildApp(options?: { logger?: boolean }) {
  const app = Fastify({
    logger:
      options?.logger === false
        ? false
        : {
            level: 'info',
            serializers: { req: serializeRequestForLog },
          },
    // Atrás de um proxy reverso: request.ip vem do X-Forwarded-For, mas só dos N proxies confiáveis
    // (o resto do cabeçalho é escrito pelo cliente e não vale para o limite de login).
    trustProxy: resolveTrustProxy(env.trustProxy),
  });

  // Headers de segurança e proteção contra abuso volumétrico em toda requisição.
  app.addHook('onRequest', async (request, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
    if (env.isProduction) {
      reply.header('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    }
    if (!countsForGlobalRateLimit(request.method, request.url)) return;
    const userId = peekAuthUserId(request);
    const { allowed, retryAfterSec } = consumeRateLimit(
      userId ? `global:u:${userId}` : `global:ip:${request.ip}`,
      GLOBAL_RATE_LIMIT_MAX,
      GLOBAL_RATE_LIMIT_WINDOW_MS
    );
    if (!allowed) {
      return reply
        .status(429)
        .header('Retry-After', String(retryAfterSec))
        .send({ error: `Muitas requisições seguidas. Aguarde ${retryAfterSec}s.` });
    }
  });

  await app.register(cors, {
    origin: env.corsOrigins,
    credentials: true,
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    // O navegador guarda o preflight por 10 min: sem isso, cada chamada do painel vira duas.
    maxAge: 600,
  });

  await app.register(multipart, {
    limits: {
      fileSize: 15 * 1024 * 1024,
    },
  });

  // Erro inesperado (banco, bug) não devolve detalhe interno ao cliente: só o log guarda.
  app.setErrorHandler((error: { statusCode?: number; message: string }, request, reply) => {
    const status = error.statusCode && error.statusCode >= 400 && error.statusCode < 500 ? error.statusCode : 500;
    if (status === 500) {
      request.log.error({ err: error }, 'erro interno');
      return reply.status(500).send({ error: 'Erro interno no servidor. Tente de novo em instantes.' });
    }
    return reply.status(status).send({ error: error.message });
  });
  app.setNotFoundHandler((_request, reply) => reply.status(404).send({ error: 'Rota não encontrada.' }));

  app.get('/api/health', async () => resolveHealthPayload());

  await app.register(authRoutes);
  await app.register(usersRoutes);
  await app.register(whatsappRoutes);
  await app.register(templatesRoutes);
  await app.register(automationsRoutes);
  await app.register(campaignsRoutes);
  await app.register(uploadsRoutes);
  await app.register(webhooksRoutes);
  await app.register(sendersRoutes);
  await app.register(contactsRoutes);
  await app.register(configRoutes);
  await app.register(importsRoutes);
  await app.register(messagesRoutes);

  return app;
}
