import { randomUUID } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  buildDuplicateKey,
  buildTemplateVariables,
  todayIsoInTimezone,
  validateAndNormalizePhone,
} from '@recado/shared';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { notifyDispatch } from '../workers/dispatch.worker.js';
import { loadCampaignSummary, serializeMessage } from './campaigns.routes.js';

/** Envio adiantado ou individual: sai à frente da fila (a janela de envio continua valendo). */
export const PRIORIDADE_ALTA = 10;

const individualSchema = z.object({
  template: z.string().trim().min(1),
  variaveis: z.array(z.string().max(2000)).optional(),
  corpoCustomizado: z.string().max(4000).optional().nullable(),
  senderId: z.string().trim().min(1).optional().nullable(),
});

const brDate = (d: Date | null) =>
  d ? `${String(d.getUTCDate()).padStart(2, '0')}/${String(d.getUTCMonth() + 1).padStart(2, '0')}/${d.getUTCFullYear()}` : '';

export async function messagesRoutes(app: FastifyInstance) {
  /** Adianta uma mensagem agendada: tira o horário marcado e coloca à frente da fila. */
  app.post('/api/messages/:id/send-now', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const msg = await prisma.campaignMessage.findUnique({ where: { id }, include: { campaign: true } });
    if (!msg) return reply.status(404).send({ error: 'Mensagem não encontrada.' });
    if (msg.status !== 'na_fila') {
      return reply.status(409).send({ error: 'Só dá para adiantar uma mensagem que ainda está na fila.' });
    }
    if (msg.campaign.pausada) {
      return reply.status(409).send({ error: 'O envio está pausado: retome-o para adiantar o envio.' });
    }
    const updated = await prisma.campaignMessage.update({
      where: { id },
      data: { agendadaPara: null, proximaTentativaEm: null, prioridade: PRIORIDADE_ALTA },
    });
    notifyDispatch();
    return { mensagem: serializeMessage(updated) };
  });

  /**
   * Mensagem nova só para um cliente. As variáveis vêm do cadastro e da última estadia (ou do
   * operador). Entra no envio do dia "Envios individuais" (um por número escolhido).
   */
  app.post('/api/contacts/:telefone/messages', { preHandler: requireAuth }, async (request, reply) => {
    const phone = validateAndNormalizePhone(decodeURIComponent((request.params as { telefone: string }).telefone));
    if (phone.erro) return reply.status(400).send({ error: 'Telefone inválido.' });
    const parsed = individualSchema.safeParse(request.body ?? {});
    if (!parsed.success) return reply.status(400).send({ error: 'Escolha a mensagem a enviar.' });
    const body = parsed.data;

    const contato = await prisma.contact.findUnique({ where: { telefone: phone.numero } });
    if (!contato) return reply.status(404).send({ error: 'Cliente não encontrado.' });
    if (contato.optOut) {
      return reply.status(409).send({ error: 'Este cliente pediu para não receber mensagens.' });
    }
    const template = await prisma.template.findUnique({ where: { nome: body.template } });
    if (!template) return reply.status(400).send({ error: 'Modelo de mensagem não encontrado.' });
    const sender = body.senderId
      ? await prisma.whatsappConnection.findUnique({ where: { id: body.senderId } })
      : null;
    if (body.senderId && !sender) return reply.status(400).send({ error: 'O número escolhido não existe mais.' });

    const reserva = await prisma.reserva.findFirst({
      where: { telefone: phone.numero },
      orderBy: [{ checkin: { sort: 'desc', nulls: 'last' } }, { criadaEm: 'desc' }],
    });
    const nomes = template.variaveis as string[];
    const checkin = brDate(reserva?.checkin ?? null);
    const checkout = brDate(reserva?.checkout ?? null);
    const variaveis =
      body.variaveis ??
      buildTemplateVariables(
        {
          nome: contato.nome ?? reserva?.nomePassageiro,
          hotel: reserva?.hotel,
          checkin,
          checkout,
          horario: reserva?.horario,
          passeio: reserva?.passeio,
          voo: reserva?.voo,
        },
        nomes
      );
    const faltando = nomes.filter((_, idx) => !(variaveis[idx] ?? '').trim());
    if (faltando.length) {
      return reply.status(400).send({ error: 'Preencha os dados que faltam na mensagem.', faltando });
    }

    const hoje = todayIsoInTimezone(new Date(), env.sendTimezone);
    const campaignId = `ind-${hoje.replace(/-/g, '')}-${sender?.id ?? 'auto'}`;
    const [, mes, dia] = hoje.split('-');
    if (!(await prisma.campaign.findUnique({ where: { id: campaignId } }))) {
      await prisma.campaign.create({
        data: {
          id: campaignId,
          nome: `Envios individuais · ${dia}/${mes}${sender ? ` · ${sender.nomeCaixa ?? sender.numero ?? sender.id}` : ''}`,
          templateNome: template.nome,
          origem: 'individual',
          senderId: sender?.id ?? null,
        },
      });
    }
    const mensagem = await prisma.campaignMessage.create({
      data: {
        id: `${campaignId}-${randomUUID().slice(0, 8)}`,
        campaignId,
        nome: contato.nome ?? reserva?.nomePassageiro ?? phone.numero,
        telefone: phone.numero,
        variaveis,
        checkin: checkin || null,
        checkout: checkout || null,
        status: 'na_fila',
        tipo: 'individual',
        templateNome: template.nome,
        corpoCustomizado: body.corpoCustomizado ?? null,
        prioridade: PRIORIDADE_ALTA,
        reservaId: reserva?.id ?? null,
        chaveDuplicata: buildDuplicateKey(phone.numero, checkin, checkout, template.id),
      },
    });
    notifyDispatch();
    return reply.status(201).send({
      mensagem: serializeMessage(mensagem),
      campanha: await loadCampaignSummary(campaignId),
    });
  });
}
