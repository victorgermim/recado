import { FastifyRequest } from 'fastify';
import { prisma } from '../config/prisma.js';

export interface AuditEntryInput {
  acao: string;
  alvo?: string | null;
  detalhes?: Record<string, unknown> | null;
}

/** Registra uma ação administrativa ou operação LGPD na trilha de auditoria. */
export async function recordAuditLog(request: FastifyRequest, input: AuditEntryInput): Promise<void> {
  const user = request.authUser;
  await prisma.auditLog.create({
    data: {
      userId: user?.userId ?? null,
      userEmail: user?.email ?? 'sistema',
      acao: input.acao,
      alvo: input.alvo ?? null,
      detalhes: (input.detalhes as any) ?? undefined,
      ip: request.ip || null,
    },
  });
}
