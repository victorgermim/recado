import { timingSafeEqual } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { isOptOutMessage, SENT_STATUSES } from '@recado/shared';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { cancelOptedOutMessages } from '../workers/dispatch.worker.js';

const WEBHOOK_BODY_LIMIT = 1024 * 1024;
const MAX_REPLY_LENGTH = 4000;
// O Chatwoot manda evento de toda a conta (inclusive conversas dos atendentes): folga grande.
const webhookLimiter = createRateLimiter({ scope: 'webhook-chatwoot', max: 1200, windowMs: 60_000 });

/**
 * Status do Chatwoot -> status interno, com os estados de onde cada um pode vir.
 * O status só avança: um "delivered" atrasado nunca rebaixa uma mensagem já lida ou respondida.
 */
const STATUS_TRANSITIONS: Record<string, { para: string; de: string[] }> = {
  sent: { para: 'enviado', de: ['enviando', 'incerto'] },
  delivered: { para: 'entregue', de: ['enviando', 'incerto', 'enviado'] },
  read: { para: 'lido', de: ['enviando', 'incerto', 'enviado', 'entregue'] },
  failed: { para: 'falhou', de: ['enviando', 'incerto', 'enviado'] },
};

function safeEqual(a: string, b: string) {
  const ab = Buffer.from(a);
  const bb = Buffer.from(b);
  return ab.length === bb.length && timingSafeEqual(ab, bb);
}

/**
 * Variações do telefone brasileiro com e sem o nono dígito: o WhatsApp de números antigos
 * às vezes chega sem o 9 (55 11 9000-0001 em vez de 55 11 90000-0001).
 */
export function phoneVariants(raw: string): string[] {
  const digits = raw.replace(/\D/g, '');
  if (!digits) return [];
  const variants = new Set([digits]);
  if (digits.startsWith('55') && digits.length === 13 && digits[4] === '9') {
    variants.add(digits.slice(0, 4) + digits.slice(5));
  }
  if (digits.startsWith('55') && digits.length === 12 && /[6-9]/.test(digits[4])) {
    variants.add(digits.slice(0, 4) + '9' + digits.slice(4));
  }
  return [...variants];
}

/**
 * No Chatwoot, `Message#webhook_data` nem sempre traz `status` na raiz do JSON:
 * o status real (`sent`, `delivered`, `read`, `failed`) vem dentro de `conversation.messages[]`
 * (`push_event_data`) ou em `conversation.last_non_activity_message`. Aceitamos tanto a raiz quanto
 * os objetos aninhados para funcionar em qualquer versão.
 */
export function extractWebhookMessageStatus(body: any): { status?: string; externalError?: string } {
  const msgId = Number(body?.id);
  const convMsgs = Array.isArray(body?.conversation?.messages) ? body.conversation.messages : [];
  const nestedFromList = msgId ? convMsgs.find((m: any) => Number(m?.id) === msgId) : undefined;
  const lastMsg = body?.conversation?.last_non_activity_message;
  const nestedFromLast = msgId && Number(lastMsg?.id) === msgId ? lastMsg : undefined;
  const nested = nestedFromList ?? nestedFromLast;

  const rawStatus = body?.status ?? nested?.status;
  const status = typeof rawStatus === 'string' && rawStatus ? rawStatus.toLowerCase() : undefined;
  const rawErr =
    body?.content_attributes?.external_error ?? nested?.content_attributes?.external_error;
  const externalError = typeof rawErr === 'string' && rawErr.trim() ? rawErr.trim() : undefined;
  return { status, externalError };
}

export async function webhooksRoutes(app: FastifyInstance) {
  app.post(
    '/api/webhooks/chatwoot',
    { preHandler: webhookLimiter, bodyLimit: WEBHOOK_BODY_LIMIT },
    async (request, reply) => {
      if (env.chatwootWebhookSecret) {
        const authHeader = request.headers.authorization;
        const bearer = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
        const provided = String(
          request.headers['x-chatwoot-secret'] || bearer || (request.query as any)?.secret || ''
        );
        if (!safeEqual(provided, env.chatwootWebhookSecret)) {
          return reply.status(401).send({ error: 'Webhook secret inválido.' });
        }
      }

    const body = (request.body ?? {}) as any;
    const event = body?.event;

    if (event !== 'message_created' && event !== 'message_updated') {
      return reply.status(200).send({ ignored: true });
    }

    // O webhook do Chatwoot é da conta inteira: ignora conversas de caixas que não são canais de envio.
    const inboxId = body?.inbox?.id ?? body?.conversation?.inbox_id;
    if (inboxId !== undefined && inboxId !== null) {
      const senders = await prisma.whatsappConnection.findMany({ select: { inboxId: true } });
      if (senders.length > 0 && !senders.some((c) => String(c.inboxId) === String(inboxId))) {
        return reply.status(200).send({ ignored: true });
      }
    }

    const messageType = body?.message_type;
    const isIncoming = messageType === 'incoming' || messageType === 0;
    const content = typeof body?.content === 'string' ? body.content.trim() : '';
    const rawConvId = body?.conversation?.id ?? body?.conversation_id;
    const conversationId = rawConvId ? Number(rawConvId) : null;
    const rawPhone =
      body?.sender?.phone_number || body?.conversation?.meta?.sender?.phone_number || '';

    if (isIncoming && content) {
      // Resposta conta para a última mensagem que de fato saiu (nunca para uma ainda na fila).
      const sentFilter = { status: { in: SENT_STATUSES } };
      const orderBy = [{ enviadaEm: { sort: 'desc' as const, nulls: 'last' as const } }, { atualizado: 'desc' as const }];

      let target = conversationId
        ? await prisma.campaignMessage.findFirst({
            where: { conversaChatwoot: conversationId, ...sentFilter },
            orderBy,
          })
        : null;

      const variants = phoneVariants(String(rawPhone));
      if (!target && variants.length > 0) {
        target = await prisma.campaignMessage.findFirst({
          where: { telefone: { in: variants }, ...sentFilter },
          orderBy,
        });
      }

      if (target) {
        await prisma.campaignMessage.update({
          where: { id: target.id },
          data: {
            status: 'respondido',
            resposta: content.slice(0, MAX_REPLY_LENGTH),
            erroMotivo: target.status === 'incerto' ? null : target.erroMotivo,
          },
        });
      }

      // Registra a resposta no contato e trata o pedido de "não quero mais receber".
      const telefone = target?.telefone ?? variants[0];
      if (telefone) {
        const optOut = isOptOutMessage(content);
        const now = new Date();
        await prisma.contact.upsert({
          where: { telefone },
          update: {
            ultimaRespostaEm: now,
            ...(optOut ? { optOut: true, optOutEm: now, optOutMensagem: content.slice(0, 500) } : {}),
          },
          create: {
            telefone,
            nome: target?.nome ?? null,
            ultimaRespostaEm: now,
            ...(optOut ? { optOut: true, optOutEm: now, optOutMensagem: content.slice(0, 500) } : {}),
          },
        });
        if (optOut) await cancelOptedOutMessages(telefone);
      }
    }

    if (event === 'message_updated' && body?.id && conversationId) {
      const { status, externalError } = extractWebhookMessageStatus(body);
      const transition = status ? STATUS_TRANSITIONS[status] : undefined;
      if (transition) {
        const msgId = `cw-${conversationId}-${body.id}`;
        await prisma.campaignMessage.updateMany({
          where: {
            OR: [{ wamid: msgId }, { conversaChatwoot: conversationId, wamid: { endsWith: `-${body.id}` } }],
            status: { in: transition.de },
          },
          data: {
            status: transition.para,
            ...(transition.para === 'falhou' && externalError ? { erroMotivo: externalError } : {}),
            ...(transition.para !== 'falhou' ? { erroMotivo: null } : {}),
          },
        });
      }
    }

      return reply.status(200).send({ ok: true });
    }
  );
}
