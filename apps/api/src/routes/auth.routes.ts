import { randomUUID, timingSafeEqual } from 'node:crypto';
import { FastifyInstance } from 'fastify';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import {
  buildClearSessionCookie,
  buildSessionCookie,
  clearLoginFailures,
  LOGIN_MAX_FAILURES_ACCOUNT,
  loginBlockedFor,
  registerLoginFailure,
  requireAuth,
  signAuthToken,
} from '../middleware/auth.middleware.js';

export const MIN_PASSWORD_LENGTH = 8;

/**
 * Hash de uma senha qualquer: e-mail inexistente também passa pelo bcrypt, para o tempo de resposta
 * não revelar quais e-mails têm conta.
 */
const DUMMY_HASH = bcrypt.hashSync(randomUUID(), 10);

/**
 * Usuários são criados (ou têm a senha zerada) direto no banco, com password_hash vazio: entram
 * com a senha provisória ADMIN_INITIAL_PASSWORD e são obrigados a trocá-la no primeiro acesso.
 * Ver docs/usuarios-e-acessos.md. Sem a variável (ou fraca em produção), ninguém entra assim.
 */
export function matchesProvisionalPassword(password: string): boolean {
  const provisoria = env.adminInitialPassword;
  if (!provisoria || (env.isProduction && provisoria.length < 12)) return false;
  const a = Buffer.from(password);
  const b = Buffer.from(provisoria);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** Senha ainda não definida pela própria pessoa (criada ou zerada pelo banco). */
export function precisaTrocarSenha(user: { passwordHash: string }): boolean {
  return !user.passwordHash;
}

/** Confere a senha informada: a provisória para quem ainda não definiu a sua, o bcrypt para os demais. */
async function senhaConfere(password: string, user: { passwordHash: string } | null): Promise<boolean> {
  // O bcrypt roda sempre, para o tempo de resposta não revelar quem existe ou está com senha provisória.
  const hashOk = await bcrypt.compare(password, user?.passwordHash || DUMMY_HASH);
  if (!user) return false;
  return precisaTrocarSenha(user) ? matchesProvisionalPassword(password) : hashOk;
}

function tooManyAttempts(reply: import('fastify').FastifyReply, blocked: number) {
  return reply
    .status(429)
    .header('Retry-After', String(blocked))
    .send({ error: `Muitas tentativas de login. Tente de novo em ${Math.ceil(blocked / 60)} min.` });
}

const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(4).max(200),
});

const changePasswordSchema = z.object({
  senhaAtual: z.string().min(1),
  novaSenha: z.string().min(MIN_PASSWORD_LENGTH).max(200),
});

const updateProfileSchema = z.object({
  name: z.string().trim().min(2, 'Informe seu nome completo (mínimo 2 caracteres).').max(120),
});

export async function authRoutes(app: FastifyInstance) {
  app.post('/api/auth/login', async (request, reply) => {
    const ipKey = `ip:${request.ip}`;
    const blockedIp = loginBlockedFor(ipKey);
    if (blockedIp > 0) return tooManyAttempts(reply, blockedIp);

    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'E-mail ou senha inválidos.' });
    }

    const email = parsed.data.email.trim().toLowerCase();
    const accountKey = `conta:${email}`;
    const blockedAccount = loginBlockedFor(accountKey, Date.now(), LOGIN_MAX_FAILURES_ACCOUNT);
    if (blockedAccount > 0) return tooManyAttempts(reply, blockedAccount);

    const user = await prisma.user.findUnique({ where: { email } });
    const ok = await senhaConfere(parsed.data.password, user);
    if (!user || !ok) {
      registerLoginFailure(ipKey);
      registerLoginFailure(accountKey);
      return reply.status(401).send({ error: 'Credenciais inválidas.' });
    }
    clearLoginFailures(ipKey);
    clearLoginFailures(accountKey);

    const token = signAuthToken({
      userId: user.id,
      email: user.email,
      name: user.name,
      role: user.role,
    });

    reply.header('Set-Cookie', buildSessionCookie(token));

    return {
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        role: user.role,
        trocarSenha: precisaTrocarSenha(user),
      },
    };
  });

  /** Encerra esta sessão: o token passa a ser recusado mesmo antes de vencer. */
  app.post('/api/auth/logout', { preHandler: requireAuth }, async (request, reply) => {
    const { jti, exp } = request.authToken!;
    await prisma.tokenRevogado.upsert({
      where: { jti },
      update: {},
      create: { jti, expiraEm: new Date(exp * 1000) },
    });
    // Token vencido já é recusado pela validade: não precisa mais ficar na lista.
    await prisma.tokenRevogado.deleteMany({ where: { expiraEm: { lt: new Date() } } });
    reply.header('Set-Cookie', buildClearSessionCookie());
    return { ok: true };
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (request) => {
    return { user: { ...request.authUser, trocarSenha: Boolean(request.trocarSenha) } };
  });

  app.patch('/api/auth/me', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = updateProfileSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        // Falha do zod sempre traz ao menos um problema, com mensagem.
        .send({ error: parsed.error.issues[0].message });
    }
    const auth = request.authUser!;
    const updated = await prisma.user.update({
      where: { id: auth.userId },
      data: { name: parsed.data.name },
    });
    const newToken = signAuthToken({
      userId: updated.id,
      email: updated.email,
      name: updated.name,
      role: updated.role,
    });
    reply.header('Set-Cookie', buildSessionCookie(newToken));
    return {
      user: {
        id: updated.id,
        name: updated.name,
        email: updated.email,
        role: updated.role,
        trocarSenha: Boolean(request.trocarSenha),
      },
    };
  });

  /**
   * Troca a própria senha (também a definição obrigatória do primeiro acesso, com a provisória
   * como senha atual). Derruba as outras sessões e devolve um token novo para esta.
   */
  app.post('/api/auth/password', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = changePasswordSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply
        .status(400)
        .send({ error: `A nova senha precisa ter pelo menos ${MIN_PASSWORD_LENGTH} caracteres.` });
    }
    const auth = request.authUser!;
    const user = await prisma.user.findUniqueOrThrow({ where: { id: auth.userId } });
    if (!(await senhaConfere(parsed.data.senhaAtual, user))) {
      return reply.status(400).send({ error: 'A senha atual não confere.' });
    }
    if (parsed.data.senhaAtual === parsed.data.novaSenha || matchesProvisionalPassword(parsed.data.novaSenha)) {
      return reply.status(400).send({ error: 'A nova senha precisa ser diferente da atual e da provisória.' });
    }

    await prisma.user.update({
      where: { id: user.id },
      data: {
        passwordHash: await bcrypt.hash(parsed.data.novaSenha, 10),
        senhaAlteradaEm: new Date(),
      },
    });
    const newToken = signAuthToken(auth);
    reply.header('Set-Cookie', buildSessionCookie(newToken));
    return { ok: true, token: newToken };
  });
}
