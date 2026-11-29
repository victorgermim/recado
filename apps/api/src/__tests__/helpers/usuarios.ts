import bcrypt from 'bcryptjs';
import { prisma } from '../../config/prisma.js';

/**
 * Cria um usuário direto no banco, como é feito em produção (não existe rota de cadastro).
 * Com `password`, já entra com senha definida; sem ela, fica com a senha provisória
 * (password_hash vazio), igual ao INSERT do docs/usuarios-e-acessos.md.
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
