import { FastifyInstance } from 'fastify';
import { env } from '../config/env.js';
import { isAdmin, requireAuth } from '../middleware/auth.middleware.js';
import { buildChatwootWebhookUrl } from '../services/webhook-url.js';

/** O que o painel precisa saber do ambiente para mostrar (ou esconder) recursos. */
export async function configRoutes(app: FastifyInstance) {
  app.get('/api/config', { preHandler: requireAuth }, async (request) => {
    const admin = isAdmin(request);
    return {
      demoMode: env.demoMode,
      janelaEnvio: env.sendWindow,
      fuso: env.sendTimezone,
      // Webhook: só o admin vê, e com o segredo mascarado. A URL completa sai de
      // GET /api/whatsapp/chatwoot/webhook-url, quando ele pede para copiar.
      webhookUrl: admin ? buildChatwootWebhookUrl(request, { mascarar: true }) : undefined,
      webhookSecretConfigurado: admin ? Boolean(env.chatwootWebhookSecret) : undefined,
    };
  });
}
