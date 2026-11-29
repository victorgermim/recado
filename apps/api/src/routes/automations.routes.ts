import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { prisma } from '../config/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware.js';

const updateRuleSchema = z.object({
  ativa: z.boolean().optional(),
  dias: z.number().int().min(0).max(30).optional(),
  horario: z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/).optional(),
  templateNome: z.string().min(1).optional(),
});

export async function automationsRoutes(app: FastifyInstance) {
  app.get('/api/automations', { preHandler: requireAuth }, async () => {
    const regras = await prisma.automationRule.findMany({
      // "inicio" antes de "fim": a ordem da jornada (desc, porque alfabeticamente "fim" vem antes).
      orderBy: { referencia: 'desc' },
    });
    return { regras };
  });

  app.patch('/api/automations/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = updateRuleSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Parâmetros de automação inválidos.' });
    }

    const existing = await prisma.automationRule.findUnique({ where: { id } });
    if (!existing) {
      return reply.status(404).send({ error: 'Regra de automação não encontrada.' });
    }

    if (parsed.data.templateNome && !(await prisma.template.findUnique({ where: { nome: parsed.data.templateNome } }))) {
      return reply.status(400).send({ error: 'Modelo de mensagem não encontrado.' });
    }

    const regra = await prisma.automationRule.update({
      where: { id },
      data: parsed.data,
    });

    return { regra };
  });
}
