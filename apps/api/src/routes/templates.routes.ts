import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../config/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware.js';

/** O WhatsApp aceita até 4096 caracteres por mensagem. */
const MAX_CORPO = 4096;
const variaveisSchema = z.array(z.string().trim().min(1).max(40)).max(20);

const createTemplateSchema = z.object({
  titulo: z.string().min(2).max(120),
  categoria: z.enum(['OPERACIONAL', 'COMERCIAL', 'UTILITY', 'MARKETING']).default('OPERACIONAL'),
  canal: z.enum(['chatwoot', 'meta']).default('chatwoot'),
  corpo: z.string().min(3).max(MAX_CORPO),
  variaveis: variaveisSchema.default([]),
});

const updateTemplateSchema = z.object({
  titulo: z.string().min(2).max(120).optional(),
  categoria: z.enum(['OPERACIONAL', 'COMERCIAL', 'UTILITY', 'MARKETING']).optional(),
  status: z.enum(['PRONTO', 'APPROVED', 'PAUSED']).optional(),
  corpo: z.string().min(3).max(MAX_CORPO).optional(),
  variaveis: variaveisSchema.optional(),
});

export async function templatesRoutes(app: FastifyInstance) {
  app.get('/api/templates', { preHandler: requireAuth }, async () => {
    const templates = await prisma.template.findMany({
      orderBy: { createdAt: 'desc' },
    });
    return { templates };
  });

  app.post('/api/templates', { preHandler: requireAdmin }, async (request, reply) => {
    const parsed = createTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados do template inválidos.' });
    }

    const { titulo, categoria, canal, corpo, variaveis } = parsed.data;
    const slugBase = titulo
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/\W+/g, '_')
      .replace(/^_|_$/g, '');

    const nome = `cw_${slugBase || 'mensagem'}_${Date.now().toString().slice(-4)}`;

    const template = await prisma.template.create({
      data: {
        nome,
        titulo: titulo.trim(),
        canal,
        categoria,
        status: canal === 'chatwoot' ? 'PRONTO' : 'APPROVED',
        idioma: 'pt_BR',
        corpo: corpo.trim(),
        variaveis,
      },
    });

    return reply.status(201).send({ template });
  });

  app.patch('/api/templates/:nome', { preHandler: requireAdmin }, async (request, reply) => {
    const { nome } = request.params as { nome: string };
    const parsed = updateTemplateSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Dados inválidos para atualizar mensagem.' });
    }

    const existing = await prisma.template.findUnique({ where: { nome } });
    if (!existing) {
      return reply.status(404).send({ error: 'Mensagem não encontrada.' });
    }

    const template = await prisma.template.update({
      where: { nome },
      data: parsed.data,
    });

    return { template };
  });

  app.delete('/api/templates/:nome', { preHandler: requireAdmin }, async (request, reply) => {
    const { nome } = request.params as { nome: string };
    const existing = await prisma.template.findUnique({ where: { nome } });
    if (!existing) {
      return reply.status(404).send({ error: 'Mensagem não encontrada.' });
    }

    // Modelo em uso não sai: a fila e as automações dependem dele.
    const [regras, naFila] = await Promise.all([
      prisma.automationRule.count({ where: { templateNome: nome } }),
      prisma.campaignMessage.count({
        where: {
          status: { in: ['na_fila', 'enviando'] },
          OR: [{ templateNome: nome }, { templateNome: null, campaign: { templateNome: nome } }],
        },
      }),
    ]);
    if (regras > 0 || naFila > 0) {
      const motivos = [
        regras > 0 ? `${regras} automação(ões)` : '',
        naFila > 0 ? `${naFila} mensagem(ns) na fila` : '',
      ].filter(Boolean);
      return reply.status(409).send({
        error: `Esta mensagem está em uso (${motivos.join(' e ')}). Troque o modelo ou espere a fila sair antes de excluir.`,
      });
    }

    await prisma.template.delete({ where: { nome } });
    return { ok: true };
  });
}
