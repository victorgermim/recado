import { randomUUID } from 'node:crypto';
import { FastifyReply, FastifyRequest } from 'fastify';
import jwt from 'jsonwebtoken';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';

export interface AuthPayload {
  userId: string;
  email: string;
  name: string;
  role: string;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthPayload;
    /** Identificador e validade do token desta requisição (usados no logout). */
    authToken?: { jti: string; exp: number };
    /** Entrou com a senha provisória: até definir a própria, só pode trocá-la ou sair. */
    trocarSenha?: boolean;
  }
}

/** Algoritmo fixo: o token nunca é aceito assinado de outro jeito (ex.: "none"). */
const JWT_ALGORITHM = 'HS256' as const;
export const AUTH_COOKIE_NAME = 'recado_session';
export const AUTH_COOKIE_MAX_AGE_SEC = 12 * 3600;
const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
/** Únicas rotas liberadas para quem ainda está com a senha provisória. */
const ROTAS_SENHA_PROVISORIA = new Set(['/api/auth/me', '/api/auth/password', '/api/auth/logout']);

export function signAuthToken(payload: AuthPayload): string {
  // jti: cada sessão tem um id próprio, que o logout revoga sem derrubar as outras.
  return jwt.sign(payload, env.jwtSecret, { expiresIn: '12h', algorithm: JWT_ALGORITHM, jwtid: randomUUID() });
}

export function buildSessionCookie(token: string, isProduction = env.isProduction): string {
  return `${AUTH_COOKIE_NAME}=${encodeURIComponent(token)}; Path=/api; HttpOnly; SameSite=Lax; Max-Age=${AUTH_COOKIE_MAX_AGE_SEC}${
    isProduction ? '; Secure' : ''
  }`;
}

export function buildClearSessionCookie(isProduction = env.isProduction): string {
  return `${AUTH_COOKIE_NAME}=; Path=/api; HttpOnly; SameSite=Lax; Max-Age=0${isProduction ? '; Secure' : ''}`;
}

export function readCookieValue(cookieHeader: string | undefined, name: string): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(';')) {
    const eq = part.indexOf('=');
    if (eq < 0) continue;
    if (part.slice(0, eq).trim() === name) {
      const raw = part.slice(eq + 1).trim();
      if (!raw) return null;
      try {
        return decodeURIComponent(raw);
      } catch {
        return null;
      }
    }
  }
  return null;
}

/** Token da requisição: Bearer no cabeçalho ou, sem ele, o cookie HttpOnly da sessão. */
function requestToken(request: FastifyRequest): { token: string | null; viaCookie: boolean } {
  const header = request.headers.authorization;
  const bearerToken = header && header.startsWith('Bearer ') ? header.slice(7).trim() : null;
  if (bearerToken) return { token: bearerToken, viaCookie: false };
  const cookieToken = readCookieValue(request.headers.cookie, AUTH_COOKIE_NAME);
  return { token: cookieToken, viaCookie: Boolean(cookieToken) };
}

/**
 * Quem está chamando, só pela assinatura do token (sem ir ao banco): usado pelo limite global
 * de requisições, para cada pessoa da equipe ter a própria cota mesmo saindo pelo mesmo IP do
 * escritório. Token ausente, inválido ou forjado: null (conta pelo IP).
 */
export function peekAuthUserId(request: FastifyRequest): string | null {
  const { token } = requestToken(request);
  if (!token) return null;
  try {
    const decoded = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] }) as Partial<AuthPayload>;
    return typeof decoded.userId === 'string' && decoded.userId ? decoded.userId : null;
  } catch {
    return null;
  }
}

/**
 * Valida o JWT (via Bearer header ou cookie HttpOnly) e confere o usuário no banco a cada requisição:
 * usuário removido, papel alterado ou senha trocada valem na hora, sem esperar o token expirar.
 */
export async function requireAuth(request: FastifyRequest, reply: FastifyReply) {
  const { token, viaCookie } = requestToken(request);

  if (!token) {
    return reply.status(401).send({ error: 'Sessão não autenticada.' });
  }

  // Autenticação por cookie em mutações exige cabeçalho explícito ou Origin confiável (defesa CSRF).
  if (viaCookie && !SAFE_METHODS.has(request.method)) {
    const customHeader = request.headers['x-requested-with'] === 'recado';
    const origin = request.headers.origin;
    const trustedOrigin = Boolean(origin && env.corsOrigins.includes(origin));
    if (!customHeader && !trustedOrigin) {
      return reply.status(403).send({ error: 'Origem da requisição não autorizada.' });
    }
  }
  let decoded: AuthPayload & { iat?: number; exp?: number; jti?: string };
  try {
    decoded = jwt.verify(token, env.jwtSecret, { algorithms: [JWT_ALGORITHM] }) as AuthPayload & {
      iat?: number;
      exp?: number;
      jti?: string;
    };
  } catch {
    return reply.status(401).send({ error: 'Sessão expirada ou inválida. Faça login novamente.' });
  }
  // Token sem id ou sem validade não pode ser revogado: só valem os emitidos por signAuthToken.
  if (!decoded.jti || !decoded.exp) {
    return reply.status(401).send({ error: 'Sessão antiga. Faça login novamente.' });
  }

  const [user, revogado] = await Promise.all([
    prisma.user.findUnique({
      where: { id: decoded.userId },
      select: { id: true, email: true, name: true, role: true, senhaAlteradaEm: true, passwordHash: true },
    }),
    prisma.tokenRevogado.findUnique({ where: { jti: decoded.jti }, select: { jti: true } }),
  ]);
  if (revogado) {
    return reply.status(401).send({ error: 'Sessão encerrada. Faça login novamente.' });
  }
  if (!user) {
    return reply.status(401).send({ error: 'Usuário não existe mais. Fale com o administrador.' });
  }
  // Token emitido antes da última troca de senha (com 1 s de folga para o próprio token novo).
  if (user.senhaAlteradaEm && (decoded.iat ?? 0) * 1000 < user.senhaAlteradaEm.getTime() - 1000) {
    return reply.status(401).send({ error: 'A senha foi alterada. Faça login novamente.' });
  }

  request.authUser = { userId: user.id, email: user.email, name: user.name, role: user.role };
  request.authToken = { jti: decoded.jti, exp: decoded.exp };
  request.trocarSenha = !user.passwordHash;
  if (request.trocarSenha && !ROTAS_SENHA_PROVISORIA.has(request.routeOptions.url as string)) {
    return reply
      .status(403)
      .send({ error: 'Defina sua senha antes de usar o painel.', code: 'TROCAR_SENHA' });
  }
}

/** Só administradores: equipe, configuração do Chatwoot, números e exclusões. */
export async function requireAdmin(request: FastifyRequest, reply: FastifyReply) {
  await requireAuth(request, reply);
  if (reply.sent) return reply;
  if (request.authUser?.role !== 'admin') {
    return reply.status(403).send({ error: 'Só administradores podem fazer isso.' });
  }
}

export function isAdmin(request: FastifyRequest) {
  return request.authUser?.role === 'admin';
}

// ---------------------------------------------------------------------------
// Limite de tentativas de login (o painel fica exposto na internet)
// ---------------------------------------------------------------------------

/** Por IP: quem erra muito de um mesmo lugar. */
export const LOGIN_MAX_FAILURES = 10;
/** Por conta: senha chutada de muitos IPs contra o mesmo e-mail. */
export const LOGIN_MAX_FAILURES_ACCOUNT = 20;
export const LOGIN_WINDOW_MS = 15 * 60_000;
/** Acima disso o mapa é varrido e as entradas vencidas saem (memória não cresce sem limite). */
export const LOGIN_SWEEP_AT = 5000;
const loginFailures = new Map<string, { count: number; firstAt: number }>();

export function loginFailureEntries() {
  return loginFailures.size;
}

export function resetLoginLimiter() {
  loginFailures.clear();
}

/** Segundos até liberar, ou 0 se a origem ainda pode tentar. */
export function loginBlockedFor(key: string, now = Date.now(), max = LOGIN_MAX_FAILURES): number {
  const entry = loginFailures.get(key);
  if (!entry) return 0;
  if (now - entry.firstAt >= LOGIN_WINDOW_MS) {
    loginFailures.delete(key);
    return 0;
  }
  return entry.count >= max ? Math.ceil((entry.firstAt + LOGIN_WINDOW_MS - now) / 1000) : 0;
}

export function registerLoginFailure(key: string, now = Date.now()) {
  if (loginFailures.size >= LOGIN_SWEEP_AT) {
    for (const [k, e] of loginFailures) {
      if (now - e.firstAt >= LOGIN_WINDOW_MS) loginFailures.delete(k);
    }
  }
  const entry = loginFailures.get(key);
  if (!entry || now - entry.firstAt >= LOGIN_WINDOW_MS) {
    loginFailures.set(key, { count: 1, firstAt: now });
  } else {
    entry.count++;
  }
}

export function clearLoginFailures(key: string) {
  loginFailures.delete(key);
}
