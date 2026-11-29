import { FastifyInstance } from 'fastify';
import { prisma } from '../config/prisma.js';
import { requireAdmin } from '../middleware/auth.middleware.js';
import { recordAuditLog } from '../services/audit.service.js';

/**
 * Equipe e acessos: só administradores, e só para consultar e remover acesso.
 * Não existe rota para criar usuário nem para redefinir a senha de alguém: isso é feito direto
 * no banco (docs/usuarios-e-acessos.md), para não haver porta de entrada pela API.
 */
export async function usersRoutes(app: FastifyInstance) {
  app.get('/api/users', { preHandler: requireAdmin }, async () => {
    const users = await prisma.user.findMany({
      orderBy: { createdAt: 'asc' },
      select: { id: true, name: true, email: true, role: true, createdAt: true, passwordHash: true },
    });
    // Nunca devolve o hash: só se a pessoa já definiu a própria senha.
    return {
      users: users.map(({ passwordHash, ...u }) => ({ ...u, senhaDefinida: Boolean(passwordHash) })),
    };
  });

  app.delete('/api/users/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    if (request.authUser?.userId === id) {
      return reply.status(400).send({ error: 'Você não pode remover seu próprio usuário.' });
    }

    const existing = await prisma.user.findUnique({ where: { id } });
    if (!existing) {
      return reply.status(404).send({ error: 'Operador não encontrado.' });
    }

    await prisma.user.delete({ where: { id } });
    await recordAuditLog(request, { acao: 'usuario_removido', alvo: existing.email });
    return { ok: true };
  });

  /** Trilha de auditoria administrativa e eventos LGPD (mais recentes primeiro). */
  app.get('/api/audit-logs', { preHandler: requireAdmin }, async () => {
    const logs = await prisma.auditLog.findMany({
      orderBy: { criadoEm: 'desc' },
      take: 100,
    });
    return { logs };
  });
}
