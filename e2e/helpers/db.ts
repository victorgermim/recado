import bcrypt from 'bcryptjs';
import { PrismaClient } from '@prisma/client';

/**
 * Senha provisória da API que o Playwright sobe (ADMIN_INITIAL_PASSWORD em playwright.config.ts).
 * É com ela que um usuário criado pelo banco faz o primeiro acesso.
 */
export const SENHA_PROVISORIA_E2E = 'provisoria-e2e-123';

/** Mesmo banco da API de dev: o DATABASE_URL da CI ou o Postgres local padrão. */
const prisma = new PrismaClient({
  datasourceUrl: process.env.DATABASE_URL || 'postgresql://recado:recado@localhost:5432/recado',
});

/**
 * Cria um usuário direto no banco, como em produção (o painel não cadastra usuários).
 * Sem `password`, fica com a senha provisória e precisa defini-la no primeiro acesso.
 */
export async function criarUsuarioNoBanco(data: {
  email: string;
  name: string;
  role?: 'admin' | 'operator';
  password?: string;
}) {
  await prisma.user.deleteMany({ where: { email: data.email } });
  return prisma.user.create({
    data: {
      email: data.email,
      name: data.name,
      role: data.role ?? 'operator',
      passwordHash: data.password ? await bcrypt.hash(data.password, 4) : '',
    },
  });
}

export async function removerUsuarioNoBanco(email: string) {
  await prisma.user.deleteMany({ where: { email } });
}
