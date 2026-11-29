import { FastifyRequest } from 'fastify';
import { env } from '../config/env.js';

/**
 * Endereço público desta API: PUBLIC_API_URL ou, sem ela, o protocolo e o host da própria
 * requisição (atrás do Traefik, vêm do X-Forwarded-* do proxy confiável).
 */
export function publicApiBase(request: FastifyRequest): string {
  return env.publicApiUrl || `${request.protocol}://${request.host}/api`;
}

/**
 * URL que o Chatwoot chama a cada mensagem. É sempre montada aqui no servidor: o painel nunca
 * escolhe para onde as conversas dos clientes vão. O Chatwoot não manda cabeçalho próprio no
 * webhook, então o segredo segue na query (o log da API já oculta ?secret=).
 */
export function buildChatwootWebhookUrl(request: FastifyRequest, opts?: { mascarar?: boolean }): string {
  const base = `${publicApiBase(request)}/webhooks/chatwoot`;
  if (!env.chatwootWebhookSecret) return base;
  const secret = opts?.mascarar ? '••••••••' : encodeURIComponent(env.chatwootWebhookSecret);
  return `${base}?secret=${secret}`;
}
