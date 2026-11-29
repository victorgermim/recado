import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import { neutralizeCsvFormula } from '@recado/shared';
import {
  buildApp,
  countsForGlobalRateLimit,
  GLOBAL_RATE_LIMIT_MAX,
  GLOBAL_RATE_LIMIT_WINDOW_MS,
  redactUrl,
  resetHealthCache,
  resolveTrustProxy,
  serializeRequestForLog,
} from '../app.js';
import { decryptSecret, encryptSecret, isEncryptedSecret, resetDecryptWarning } from '../config/crypto.js';
import { env, parseTrustProxy } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import {
  AUTH_COOKIE_NAME,
  buildClearSessionCookie,
  buildSessionCookie,
  LOGIN_MAX_FAILURES_ACCOUNT,
  LOGIN_SWEEP_AT,
  LOGIN_WINDOW_MS,
  loginFailureEntries,
  peekAuthUserId,
  readCookieValue,
  registerLoginFailure,
  resetLoginLimiter,
  signAuthToken,
} from '../middleware/auth.middleware.js';
import {
  consumeRateLimit,
  createRateLimiter,
  RATE_SWEEP_AT,
  rateLimitEntries,
  resetRateLimiters,
} from '../middleware/rate-limit.js';
import { recordAuditLog } from '../services/audit.service.js';
import { encryptLegacyConnectionSecrets } from '../services/credentials.service.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';

/**
 * Regressões de segurança: cada teste trava uma correção da revisão (limite de login com proxy,
 * JWT, headers, logs, erros internos, CSV e integridade de modelos).
 */
describe('segurança da API', () => {
  let app: FastifyInstance;
  let token = '';
  const prevTrust = env.trustProxy;

  const login = (email: string, password: string, xff?: string) =>
    app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: xff ? { 'x-forwarded-for': xff } : {},
      payload: { email, password },
    });
  const auth = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    // Como em produção: só o proxy da frente (Traefik) é confiável.
    env.trustProxy = 1;
    app = await buildApp({ logger: false });
    await app.ready();
    token = (await login('demo@exemplo.com', 'recado-demo')).json().token;
  });

  beforeEach(() => {
    resetLoginLimiter();
    resetRateLimiters();
    resetHealthCache();
  });

  afterAll(async () => {
    env.trustProxy = prevTrust;
    resetLoginLimiter();
    resetRateLimiters();
    resetHealthCache();
    await prisma.campaign.deleteMany({ where: { id: { startsWith: 'seg-' } } });
    await prisma.template.deleteMany({ where: { nome: { startsWith: 'seg_' } } });
    await app?.close();
    await prisma.$disconnect();
  });

  it('confiança no proxy: nunca "todos" (o cliente não escolhe o próprio IP)', () => {
    expect(parseTrustProxy(undefined, true)).toBe(1);
    expect(parseTrustProxy('', false)).toBe(false);
    expect(parseTrustProxy('true', false)).toBe(1);
    expect(parseTrustProxy('não', true)).toBe(false);
    expect(parseTrustProxy('2', true)).toBe(2);
    expect(parseTrustProxy(' 10.0.0.0/8,172.16.0.0/12 ', true)).toBe('10.0.0.0/8,172.16.0.0/12');
    const fn = resolveTrustProxy(1) as (addr: string, hop: number) => boolean;
    expect([fn('x', 0), fn('x', 1)]).toEqual([true, false]);
    expect(resolveTrustProxy('10.0.0.0/8')).toBe('10.0.0.0/8');
    expect(resolveTrustProxy(false)).toBe(false);
  });

  it('X-Forwarded-For forjado não dribla o limite de login por IP', async () => {
    const codes: number[] = [];
    for (let i = 0; i < 12; i++) {
      // O cliente inventa um IP diferente a cada vez; o Traefik acrescenta o IP real no fim.
      codes.push((await login(`ninguem${i}@exemplo.com`, 'errada-123', `10.9.${i}.${i}, 203.0.113.7`)).statusCode);
    }
    expect(codes.slice(0, 10).every((c) => c === 401)).toBe(true);
    expect(codes.slice(10)).toEqual([429, 429]);
  });

  it('muitos IPs contra a mesma conta: bloqueia a conta, inclusive para a senha certa', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES_ACCOUNT; i++) {
      expect((await login('demo@exemplo.com', 'chute-errado', `198.51.100.${i}`)).statusCode).toBe(401);
    }
    const bloqueado = await login('demo@exemplo.com', 'recado-demo', '198.51.100.200');
    expect(bloqueado.statusCode).toBe(429);
    expect(Number(bloqueado.headers['retry-after'])).toBeGreaterThan(0);
  });

  it('o mapa de tentativas não cresce sem limite', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < LOGIN_SWEEP_AT - 1; i++) registerLoginFailure(`ip:velho-${i}`, t0);
    registerLoginFailure('ip:recente', t0 + LOGIN_WINDOW_MS); // ainda dentro da janela
    expect(loginFailureEntries()).toBe(LOGIN_SWEEP_AT);
    registerLoginFailure('ip:novo', t0 + LOGIN_WINDOW_MS + 1);
    // Saem só as vencidas: fica a recente e entra a nova.
    expect(loginFailureEntries()).toBe(2);
  });

  it('JWT só vale assinado com HS256 pela chave do servidor', async () => {
    const payload = { userId: 'x', email: 'a@b.c', name: 'A', role: 'admin' };
    const hs512 = jwt.sign(payload, env.jwtSecret, { algorithm: 'HS512' });
    const none = jwt.sign(payload, '', { algorithm: 'none' });
    for (const t of [hs512, none]) {
      const res = await app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${t}` } });
      expect(res.statusCode).toBe(401);
    }
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: auth() })).statusCode).toBe(200);
  });

  it('headers de segurança em toda resposta; HSTS só em produção', async () => {
    let res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.headers).toMatchObject({
      'x-content-type-options': 'nosniff',
      'x-frame-options': 'DENY',
      'referrer-policy': 'no-referrer',
      'content-security-policy': "default-src 'none'; frame-ancestors 'none'",
    });
    expect(res.headers['strict-transport-security']).toBeUndefined();
    env.isProduction = true;
    try {
      res = await app.inject({ method: 'GET', url: '/api/rota-que-nao-existe' });
      expect(res.headers['strict-transport-security']).toContain('max-age=31536000');
    } finally {
      env.isProduction = false;
    }
  });

  it('erro interno não vaza detalhe; erro do cliente e rota inexistente respondem claro', async () => {
    const original = prisma.template.findMany;
    (prisma.template as any).findMany = async () => {
      throw new Error('relation "templates" does not exist (detalhe interno)');
    };
    try {
      const res = await app.inject({ method: 'GET', url: '/api/templates', headers: auth() });
      expect(res.statusCode).toBe(500);
      expect(res.body).not.toContain('relation');
      expect(res.json().error).toContain('Erro interno');
    } finally {
      (prisma.template as any).findMany = original;
    }
    const jsonQuebrado = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      headers: { 'content-type': 'application/json' },
      payload: '{"email":',
    });
    expect(jsonQuebrado.statusCode).toBe(400);
    expect(jsonQuebrado.json()).toHaveProperty('error');
    const nada = await app.inject({ method: 'GET', url: '/api/nao-existe' });
    expect(nada.json()).toEqual({ error: 'Rota não encontrada.' });
  });

  it('segredo do webhook não vai para o log', () => {
    expect(redactUrl('/api/webhooks/chatwoot?secret=abc123&x=1')).toBe('/api/webhooks/chatwoot?secret=[oculto]&x=1');
    expect(redactUrl('/api/x?api_access_token=t&TOKEN=y')).toBe('/api/x?api_access_token=[oculto]&TOKEN=[oculto]');
    expect(serializeRequestForLog({ method: 'POST', url: '/w?secret=s', ip: '1.2.3.4' })).toEqual({
      method: 'POST',
      url: '/w?secret=[oculto]',
      remoteAddress: '1.2.3.4',
    });
    expect(serializeRequestForLog({}).url).toBe('');
  });

  it('relatório CSV neutraliza fórmula vinda do cliente', async () => {
    expect(neutralizeCsvFormula('=HYPERLINK("http://x")')).toBe(`'=HYPERLINK("http://x")`);
    expect(['+1', '-2', '@soma', '\tx', 'normal'].map(neutralizeCsvFormula)).toEqual([
      "'+1",
      "'-2",
      "'@soma",
      "'\tx",
      'normal',
    ]);
    await prisma.campaign.create({
      data: {
        id: 'seg-csv',
        nome: 'CSV',
        templateNome: 'volte_sempre_pos_atendimento',
        mensagens: {
          create: [
            {
              id: 'seg-csv-0',
              nome: '=cmd|"/c calc"!A1',
              telefone: '5511900000001',
              variaveis: [],
              status: 'respondido',
              resposta: '=HYPERLINK("http://evil","clique")',
            },
          ],
        },
      },
    });
    const csv = (await app.inject({ method: 'GET', url: '/api/campaigns/seg-csv/report.csv', headers: auth() })).body;
    expect(csv).toContain(`"'=cmd|""/c calc""!A1"`);
    expect(csv).toContain(`"'=HYPERLINK(""http://evil"",""clique"")"`);
  });

  it('modelo em uso não pode ser apagado; tamanhos e horários inválidos são recusados', async () => {
    const tpl = (body: unknown) => app.inject({ method: 'POST', url: '/api/templates', headers: auth(), payload: body as any });
    expect((await tpl({ titulo: 'Grande', corpo: 'x'.repeat(4097) })).statusCode).toBe(400);
    expect((await tpl({ titulo: 'Vars', corpo: 'Oi {{1}}', variaveis: Array(21).fill('v') })).statusCode).toBe(400);

    await prisma.template.createMany({
      data: [
        { nome: 'seg_regra', titulo: 'Regra', corpo: 'Oi {{1}}', variaveis: ['nome'] },
        { nome: 'seg_fila', titulo: 'Fila', corpo: 'Oi {{1}}', variaveis: ['nome'] },
        { nome: 'seg_fila_campanha', titulo: 'Fila 2', corpo: 'Oi {{1}}', variaveis: ['nome'] },
        { nome: 'seg_livre', titulo: 'Livre', corpo: 'Oi {{1}}', variaveis: ['nome'] },
      ],
    });
    const regra = await prisma.automationRule.findUniqueOrThrow({ where: { id: 'volte_sempre' } });
    await prisma.automationRule.update({ where: { id: 'volte_sempre' }, data: { templateNome: 'seg_regra' } });
    await prisma.campaign.create({
      data: {
        id: 'seg-fila',
        nome: 'Fila',
        templateNome: 'seg_fila_campanha',
        mensagens: {
          create: [
            { id: 'seg-fila-0', nome: 'A', telefone: '5511900000002', variaveis: ['A'], templateNome: 'seg_fila' },
            { id: 'seg-fila-1', nome: 'B', telefone: '5511900000003', variaveis: ['B'] },
          ],
        },
      },
    });
    const del = (nome: string) =>
      app.inject({ method: 'DELETE', url: `/api/templates/${nome}`, headers: auth() });
    try {
      const emRegra = await del('seg_regra');
      expect(emRegra.statusCode).toBe(409);
      expect(emRegra.json().error).toContain('automação');
      expect((await del('seg_fila')).json().error).toContain('na fila');
      expect((await del('seg_fila_campanha')).statusCode).toBe(409);
      expect((await del('seg_livre')).statusCode).toBe(200);
    } finally {
      await prisma.automationRule.update({ where: { id: 'volte_sempre' }, data: { templateNome: regra.templateNome } });
    }

    const patchRule = (payload: unknown) =>
      app.inject({ method: 'PATCH', url: '/api/automations/volte_sempre', headers: auth(), payload: payload as any });
    expect((await patchRule({ horario: '24:00' })).statusCode).toBe(400);
    expect((await patchRule({ horario: '09:60' })).statusCode).toBe(400);
    expect((await patchRule({ templateNome: 'nao_existe' })).json().error).toContain('não encontrado');
    expect((await patchRule({ horario: '23:59' })).statusCode).toBe(200);
    await patchRule({ horario: regra.horario });
  });

  it('logout revoga só a sessão atual; token antigo (sem id) é recusado; lista se limpa sozinha', async () => {
    const sessaoA = (await login('demo@exemplo.com', 'recado-demo')).json().token as string;
    const sessaoB = (await login('demo@exemplo.com', 'recado-demo')).json().token as string;
    const me = (t: string) => app.inject({ method: 'GET', url: '/api/auth/me', headers: { authorization: `Bearer ${t}` } });
    const sair = (t: string) => app.inject({ method: 'POST', url: '/api/auth/logout', headers: { authorization: `Bearer ${t}` } });

    // Entrada vencida na lista: o logout aproveita para limpar.
    await prisma.tokenRevogado.create({ data: { jti: 'seg-vencido', expiraEm: new Date(Date.now() - 1000) } });

    expect((await sair(sessaoA)).json()).toEqual({ ok: true });
    const depois = await me(sessaoA);
    expect(depois.statusCode).toBe(401);
    expect(depois.json().error).toContain('Sessão encerrada');
    expect((await sair(sessaoA)).statusCode).toBe(401);
    expect((await me(sessaoB)).statusCode).toBe(200); // outra sessão continua
    expect(await prisma.tokenRevogado.findUnique({ where: { jti: 'seg-vencido' } })).toBeNull();
    const revogado = await prisma.tokenRevogado.findFirstOrThrow({ orderBy: { criadoEm: 'desc' } });
    expect(revogado.expiraEm.getTime()).toBeGreaterThan(Date.now() + 11 * 3600 * 1000);
    expect(revogado.expiraEm.getTime()).toBeLessThan(Date.now() + 13 * 3600 * 1000);

    const semId = jwt.sign({ userId: 'x', email: 'a@b.c', name: 'A', role: 'admin' }, env.jwtSecret, {
      algorithm: 'HS256',
      expiresIn: '1h',
    });
    const antigo = await me(semId);
    expect(antigo.statusCode).toBe(401);
    expect(antigo.json().error).toContain('Sessão antiga');
    await prisma.tokenRevogado.deleteMany({});
  });

  it('criptografia AES-256-GCM em repouso (encryptSecret / decryptSecret) com HKDF e compatibilidade legada', () => {
    expect(encryptSecret('')).toBe('');
    expect(encryptSecret(null)).toBe('');
    expect(decryptSecret('')).toBe('');
    expect(decryptSecret(undefined)).toBe('');
    expect(decryptSecret('token-legado-puro')).toBe('token-legado-puro');

    const enc = encryptSecret('  meu-token-chatwoot-123  ');
    expect(enc.startsWith('enc:v1:')).toBe(true);
    // Idempotente se já criptografado
    expect(encryptSecret(enc)).toBe(enc);
    expect(decryptSecret(enc)).toBe('meu-token-chatwoot-123');

    // Malformado ou adulterado -> vazio sem quebrar
    expect(decryptSecret('enc:v1:apenas-duas:partes')).toBe('');
    expect(decryptSecret('enc:v1:000000000000000000000000:00000000000000000000000000000000:abcd')).toBe('');

    // Chave dedicada CREDENTIALS_SECRET isola dos tokens derivados de JWT_SECRET
    const prevCred = env.credentialsSecret;
    env.credentialsSecret = 'chave-exclusiva-para-credenciais-32b';
    try {
      expect(decryptSecret(enc)).toBe('');
      const encDedicated = encryptSecret('segredo-2');
      expect(decryptSecret(encDedicated)).toBe('segredo-2');
    } finally {
      env.credentialsSecret = prevCred;
    }
  });

  it('token que não abre (chave trocada) avisa no log uma vez; tokens antigos em texto puro são cifrados no boot', async () => {
    resetDecryptWarning();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      expect(isEncryptedSecret('enc:v1:a:b:c')).toBe(true);
      expect(isEncryptedSecret('texto-puro')).toBe(false);
      expect(isEncryptedSecret(null)).toBe(false);

      expect(decryptSecret('enc:v1:apenas-duas:partes')).toBe('');
      expect(decryptSecret('enc:v1:000000000000000000000000:00000000000000000000000000000000:abcd')).toBe('');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0][0])).toContain('CREDENTIALS_SECRET');
    } finally {
      warn.mockRestore();
      resetDecryptWarning();
    }

    const ids = ['cred-legado-1', 'cred-legado-2', 'cred-cifrado'];
    await prisma.whatsappConnection.deleteMany({ where: { id: { in: ids } } });
    const jaCifrado = encryptSecret('ja-cifrado');
    await prisma.whatsappConnection.createMany({
      data: [
        { id: 'cred-legado-1', provider: 'chatwoot', url: 'https://cw.exemplo', accountId: '1', inboxId: '71', token: 'token-puro' },
        { id: 'cred-legado-2', provider: 'chatwoot', url: 'https://cw.exemplo', accountId: '1', inboxId: '72', token: jaCifrado },
        { id: 'cred-cifrado', provider: 'chatwoot', url: 'https://cw.exemplo', accountId: '1', inboxId: '73', token: jaCifrado },
      ],
    });
    try {
      expect(await encryptLegacyConnectionSecrets()).toBeGreaterThanOrEqual(1);
      const rows = await prisma.whatsappConnection.findMany({ where: { id: { in: ids } }, orderBy: { id: 'asc' } });
      for (const row of rows) {
        expect(isEncryptedSecret(row.token)).toBe(true);
      }
      const byId = Object.fromEntries(rows.map((r) => [r.id, r]));
      expect(decryptSecret(byId['cred-legado-1'].token)).toBe('token-puro');
      expect(byId['cred-cifrado'].token).toBe(jaCifrado);
      // Idempotente: rodar de novo não mexe em nada
      expect(await encryptLegacyConnectionSecrets()).toBe(0);
    } finally {
      await prisma.whatsappConnection.deleteMany({ where: { id: { in: ids } } });
    }
  });

  it('sessão via cookie HttpOnly exige cabeçalho CSRF ou Origin confiável em mutações e trata cookies malformados', async () => {
    expect(buildSessionCookie('tok-1', false)).toContain(`${AUTH_COOKIE_NAME}=tok-1; Path=/api; HttpOnly; SameSite=Lax`);
    expect(buildSessionCookie('tok-1', false)).not.toContain('Secure');
    expect(buildSessionCookie('tok-1', true)).toContain('; Secure');
    expect(buildSessionCookie('tok-1')).toContain(AUTH_COOKIE_NAME);
    expect(buildClearSessionCookie(false)).toContain('Max-Age=0');
    expect(buildClearSessionCookie(true)).toContain('Max-Age=0; Secure');
    expect(buildClearSessionCookie()).toContain('Max-Age=0');

    expect(readCookieValue(undefined, AUTH_COOKIE_NAME)).toBeNull();
    expect(readCookieValue('sem_igual; outro=1', AUTH_COOKIE_NAME)).toBeNull();
    expect(readCookieValue(`${AUTH_COOKIE_NAME}=   `, AUTH_COOKIE_NAME)).toBeNull();
    expect(readCookieValue(`${AUTH_COOKIE_NAME}=%E0%A4%A`, AUTH_COOKIE_NAME)).toBeNull();
    expect(readCookieValue(`a=1; ${AUTH_COOKIE_NAME}=abc%20123`, AUTH_COOKIE_NAME)).toBe('abc 123');

    const loginRes = await login('demo@exemplo.com', 'recado-demo');
    expect(loginRes.headers['set-cookie']).toContain(`${AUTH_COOKIE_NAME}=`);
    const sessionToken = loginRes.json().token as string;
    const cookieHeader = `${AUTH_COOKIE_NAME}=${encodeURIComponent(sessionToken)}`;

    // GET com cookie funciona sem cabeçalho extra
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: { cookie: cookieHeader } })).statusCode
    ).toBe(200);

    // POST com cookie SEM X-Requested-With nem Origin confiável -> bloqueado (403 CSRF)
    const noCsrf = await app.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { cookie: cookieHeader },
      payload: {},
    });
    expect(noCsrf.statusCode).toBe(403);

    const untrustedOrigin = await app.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { cookie: cookieHeader, origin: 'https://atacante.exemplo' },
      payload: {},
    });
    expect(untrustedOrigin.statusCode).toBe(403);

    // POST com Origin confiável -> permitido
    const trustedOrigin = await app.inject({
      method: 'POST',
      url: '/api/campaigns/nao-existe/pause',
      headers: { cookie: cookieHeader, origin: env.corsOrigins[0] },
      payload: {},
    });
    expect(trustedOrigin.statusCode).toBe(404);

    // POST com X-Requested-With: recado -> permitido (inclusive logout que limpa o cookie)
    const logoutRes = await app.inject({
      method: 'POST',
      url: '/api/auth/logout',
      headers: { cookie: cookieHeader, 'x-requested-with': 'recado' },
      payload: {},
    });
    expect(logoutRes.statusCode).toBe(200);
    expect(logoutRes.headers['set-cookie']).toContain('Max-Age=0');
  });

  it('rate limiter com varredura limitada, limite global por IP, cache single-flight de /api/health e auditoria fallback', async () => {
    resetRateLimiters();
    const t0 = 2_000_000;
    for (let i = 0; i < RATE_SWEEP_AT - 1; i++) {
      consumeRateLimit(`old:${i}`, 5, 1000, t0);
    }
    consumeRateLimit('active:1', 2, 10_000, t0 + 1000);
    expect(rateLimitEntries()).toBe(RATE_SWEEP_AT);

    // Varre expirados ao atingir RATE_SWEEP_AT, preservando o ativo
    expect(consumeRateLimit('active:1', 2, 10_000, t0 + 1500)).toEqual({ allowed: true, retryAfterSec: 0 });
    expect(rateLimitEntries()).toBe(1);
    const blocked = consumeRateLimit('active:1', 2, 10_000, t0 + 1500);
    expect(blocked.allowed).toBe(false);
    expect(blocked.retryAfterSec).toBeGreaterThan(0);
    // Janela vencida renova o bucket
    expect(consumeRateLimit('active:1', 2, 10_000, t0 + 20_000)).toEqual({ allowed: true, retryAfterSec: 0 });

    // createRateLimiter por usuário autenticado e por IP anônimo
    const limiter = createRateLimiter({ scope: 'teste-rl', max: 1, windowMs: 60_000 });
    const fakeReply = () => {
      const r: any = {
        code: 200,
        headers: {} as Record<string, string>,
        body: null as unknown,
        status(c: number) {
          r.code = c;
          return r;
        },
        header(k: string, v: string) {
          r.headers[k] = v;
          return r;
        },
        send(b: unknown) {
          r.body = b;
          return r;
        },
      };
      return r;
    };
    const rep1 = fakeReply();
    await limiter({ ip: '198.51.100.1' } as any, rep1 as any);
    expect(rep1.code).toBe(200);
    const rep2 = fakeReply();
    await limiter({ ip: '198.51.100.1' } as any, rep2 as any);
    expect(rep2.code).toBe(429);

    const repAuth1 = fakeReply();
    await limiter({ ip: '198.51.100.1', authUser: { userId: 'u-1' } } as any, repAuth1 as any);
    expect(repAuth1.code).toBe(200);

    // Limite global em onRequest: sem token válido conta pelo IP...
    for (let i = 0; i < GLOBAL_RATE_LIMIT_MAX; i++) {
      consumeRateLimit('global:ip:203.0.113.88', GLOBAL_RATE_LIMIT_MAX, GLOBAL_RATE_LIMIT_WINDOW_MS);
    }
    const doEscritorio = (headers: Record<string, string> = {}, method: 'GET' | 'OPTIONS' = 'GET', url = '/api/auth/me') =>
      app.inject({ method, url, headers: { 'x-forwarded-for': '203.0.113.88', ...headers } });
    const anonimo = await doEscritorio();
    expect(anonimo.statusCode).toBe(429);
    expect(anonimo.headers['retry-after']).toBeDefined();
    // ...token forjado também (a assinatura é conferida)...
    const forjado = jwt.sign({ userId: 'qualquer' }, 'outra-chave', { algorithm: 'HS256' });
    expect((await doEscritorio({ authorization: `Bearer ${forjado}` })).statusCode).toBe(429);
    expect((await doEscritorio({ cookie: `${AUTH_COOKIE_NAME}=lixo` })).statusCode).toBe(429);
    // ...mas quem está logado tem a própria cota, mesmo saindo pelo IP do escritório.
    const admin = await prisma.user.findFirstOrThrow({ where: { email: env.adminEmail } });
    const tokenAdmin = signAuthToken({ userId: admin.id, email: admin.email, name: admin.name, role: admin.role });
    expect((await doEscritorio({ authorization: `Bearer ${tokenAdmin}` })).statusCode).toBe(200);
    expect((await doEscritorio({ cookie: `${AUTH_COOKIE_NAME}=${tokenAdmin}` })).statusCode).toBe(200);
    // Preflight, healthcheck e webhook (que tem limite próprio) não entram na conta
    expect(
      (await doEscritorio({ origin: env.corsOrigins[0], 'access-control-request-method': 'POST' }, 'OPTIONS')).statusCode
    ).toBe(204);
    expect((await doEscritorio({}, 'GET', '/api/health?x=1')).statusCode).toBe(200);
    expect(countsForGlobalRateLimit('POST', '/api/webhooks/chatwoot?secret=x')).toBe(false);
    expect(countsForGlobalRateLimit('GET', '/api/campaigns')).toBe(true);
    // Token assinado sem userId conta pelo IP
    const semUsuario = jwt.sign({ email: 'x@y' }, env.jwtSecret, { algorithm: 'HS256' });
    expect(peekAuthUserId({ headers: { authorization: `Bearer ${semUsuario}` } } as any)).toBeNull();
    expect(peekAuthUserId({ headers: {} } as any)).toBeNull();
    resetRateLimiters();

    // Cache + single-flight em /api/health
    const prevCache = env.healthCacheMs;
    env.healthCacheMs = 5000;
    resetHealthCache();
    try {
      const [h1, h2] = await Promise.all([
        app.inject({ method: 'GET', url: '/api/health' }),
        app.inject({ method: 'GET', url: '/api/health' }),
      ]);
      expect(h1.statusCode).toBe(200);
      expect(h2.json().timestamp).toBe(h1.json().timestamp);
      const h3 = await app.inject({ method: 'GET', url: '/api/health' });
      expect(h3.json().timestamp).toBe(h1.json().timestamp);
    } finally {
      env.healthCacheMs = prevCache;
      resetHealthCache();
    }

    // recordAuditLog sem usuário autenticado nem IP (evento interno/sistema)
    await recordAuditLog({ ip: '' } as any, { acao: 'sistema_teste' });
    const sysLog = await prisma.auditLog.findFirst({ where: { acao: 'sistema_teste' } });
    expect(sysLog).toMatchObject({ userEmail: 'sistema', userId: null, alvo: null, ip: null });
    await prisma.auditLog.deleteMany({ where: { acao: 'sistema_teste' } });
  });
});
