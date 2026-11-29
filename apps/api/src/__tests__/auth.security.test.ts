import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import {
  LOGIN_MAX_FAILURES,
  LOGIN_WINDOW_MS,
  loginBlockedFor,
  registerLoginFailure,
  resetLoginLimiter,
} from '../middleware/auth.middleware.js';
import { resetRateLimiters } from '../middleware/rate-limit.js';
import { matchesProvisionalPassword, precisaTrocarSenha } from '../routes/auth.routes.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { criarUsuarioNoBanco } from './helpers/usuarios.js';

const OP_EMAIL = 'operador.seguranca@exemplo.com';
const OP_PASS = 'senha-operador-1';

describe('segurança: login, senhas e permissões', () => {
  let app: FastifyInstance;
  let adminToken = '';
  let opToken = '';
  let opId = '';

  async function login(email: string, password: string) {
    return app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
  }
  const bearer = (t: string) => ({ authorization: `Bearer ${t}` });

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    app = await buildApp({ logger: false });
    await app.ready();
  });

  beforeEach(async () => {
    resetLoginLimiter();
    resetRateLimiters();
    adminToken = (await login('demo@exemplo.com', 'recado-demo')).json().token;
    opId = (await criarUsuarioNoBanco({ name: 'Operador Segurança', email: OP_EMAIL, password: OP_PASS })).id;
    // Garante iat posterior à criação.
    opToken = (await login(OP_EMAIL, OP_PASS)).json().token;
  });

  afterAll(async () => {
    await prisma.user.deleteMany({ where: { email: OP_EMAIL } });
    resetLoginLimiter();
    await app?.close();
    await prisma.$disconnect();
  });

  it('bloqueia o IP depois de muitas senhas erradas e libera ao acertar antes do limite', async () => {
    for (let i = 0; i < LOGIN_MAX_FAILURES - 1; i++) {
      expect((await login('demo@exemplo.com', 'errada')).statusCode).toBe(401);
    }
    // Acertar antes do limite zera o contador.
    expect((await login('demo@exemplo.com', 'recado-demo')).statusCode).toBe(200);
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) {
      await login('naoexiste@exemplo.com', 'errada');
    }
    const blocked = await login('demo@exemplo.com', 'recado-demo');
    expect(blocked.statusCode).toBe(429);
    expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
    expect(blocked.json().error).toContain('Muitas tentativas');
  });

  it('a janela do limite de login expira', () => {
    const t0 = 1_000_000;
    for (let i = 0; i < LOGIN_MAX_FAILURES; i++) registerLoginFailure('ip:x', t0);
    expect(loginBlockedFor('ip:x', t0 + 1000)).toBeGreaterThan(0);
    expect(loginBlockedFor('ip:x', t0 + LOGIN_WINDOW_MS)).toBe(0);
    registerLoginFailure('ip:x', t0 + LOGIN_WINDOW_MS + 1);
    expect(loginBlockedFor('ip:x', t0 + LOGIN_WINDOW_MS + 2)).toBe(0);
  });

  it('troca a própria senha: valida, derruba a sessão antiga e devolve token novo', async () => {
    const change = (payload: unknown, token = opToken) =>
      app.inject({ method: 'POST', url: '/api/auth/password', headers: bearer(token), payload: payload as any });

    expect((await change({ senhaAtual: 'errada', novaSenha: 'nova-senha-123' })).statusCode).toBe(400);
    expect((await change({ senhaAtual: OP_PASS, novaSenha: 'curta' })).statusCode).toBe(400);
    expect((await change({ senhaAtual: OP_PASS, novaSenha: OP_PASS })).statusCode).toBe(400);

    // Espera virar o segundo: o token antigo precisa ser anterior à troca.
    await new Promise((r) => setTimeout(r, 1100));
    const ok = await change({ senhaAtual: OP_PASS, novaSenha: 'nova-senha-123' });
    expect(ok.statusCode).toBe(200);
    const newToken = ok.json().token as string;

    const old = await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(opToken) });
    expect(old.statusCode).toBe(401);
    expect(old.json().error).toContain('senha foi alterada');
    expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(newToken) })).statusCode).toBe(200);
    expect((await login(OP_EMAIL, 'nova-senha-123')).statusCode).toBe(200);
  });

  it('edita o próprio nome (Minha conta): valida, salva e renova a sessão com o nome novo', async () => {
    const patch = (payload: unknown, headers: Record<string, string> = bearer(opToken)) =>
      app.inject({ method: 'PATCH', url: '/api/auth/me', headers, payload: payload as any });

    expect((await patch({ name: 'X Y' }, {})).statusCode).toBe(401);
    const curto = await patch({ name: '  a  ' });
    expect(curto.statusCode).toBe(400);
    expect(curto.json().error).toContain('mínimo 2');
    expect((await patch({})).statusCode).toBe(400);
    const semCorpo = await app.inject({ method: 'PATCH', url: '/api/auth/me', headers: bearer(opToken) });
    expect(semCorpo.statusCode).toBe(400);
    expect(semCorpo.json().error).toBeTruthy();

    const ok = await patch({ name: '  Operadora Renomeada  ' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().user).toEqual({
      id: opId,
      name: 'Operadora Renomeada',
      email: OP_EMAIL,
      role: 'operator',
      trocarSenha: false,
    });
    expect((await prisma.user.findUnique({ where: { id: opId } }))?.name).toBe('Operadora Renomeada');

    // O cookie novo já carrega o nome atualizado (o topo e a lateral leem da sessão).
    const cookie = String(ok.headers['set-cookie']);
    expect(cookie).toContain('HttpOnly');
    const novoToken = decodeURIComponent(cookie.split(';')[0].split('=').slice(1).join('='));
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(novoToken) });
    expect(me.json().user.name).toBe('Operadora Renomeada');
  });

  it('senha esquecida: zerar a senha pelo banco derruba a sessão e a pessoa volta pela provisória', async () => {
    const prevProv = env.adminInitialPassword;
    env.adminInitialPassword = 'provisoria-segura-123';
    try {
      await new Promise((r) => setTimeout(r, 1100));
      // O mesmo UPDATE do docs/usuarios-e-acessos.md
      await prisma.user.update({ where: { id: opId }, data: { passwordHash: '', senhaAlteradaEm: new Date() } });

      expect((await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(opToken) })).statusCode).toBe(401);
      expect((await login(OP_EMAIL, OP_PASS)).statusCode).toBe(401);
      const prov = await login(OP_EMAIL, 'provisoria-segura-123');
      expect(prov.statusCode).toBe(200);
      expect(prov.json().user.trocarSenha).toBe(true);
    } finally {
      env.adminInitialPassword = prevProv;
    }
  });

  it('primeiro acesso: usuário criado pelo banco entra com a provisória e só libera o painel após definir a senha', async () => {
    const prevProv = env.adminInitialPassword;
    const NOVO = 'primeiro.acesso@exemplo.com';
    env.adminInitialPassword = 'provisoria-segura-123';
    try {
      const novo = await criarUsuarioNoBanco({ name: 'Primeiro Acesso', email: NOVO, role: 'admin' });

      expect((await login(NOVO, 'qualquer-coisa')).statusCode).toBe(401);
      const entrada = await login(NOVO, 'provisoria-segura-123');
      expect(entrada.statusCode).toBe(200);
      expect(entrada.json().user).toMatchObject({ email: NOVO, role: 'admin', trocarSenha: true });
      const tok = entrada.json().token;

      // Com a provisória, só dá para ver a própria sessão, trocar a senha ou sair
      const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(tok) });
      expect(me.json().user).toMatchObject({ email: NOVO, trocarSenha: true });
      for (const [method, url] of [
        ['GET', '/api/campaigns'],
        ['GET', '/api/users'],
        ['GET', '/api/config'],
        ['POST', '/api/whatsapp/chatwoot/test'],
      ] as const) {
        const res = await app.inject({ method, url, headers: bearer(tok), payload: method === 'POST' ? {} : undefined });
        expect(res.statusCode, `${method} ${url}`).toBe(403);
        expect(res.json().code).toBe('TROCAR_SENHA');
      }

      const trocar = (senhaAtual: string, novaSenha: string) =>
        app.inject({ method: 'POST', url: '/api/auth/password', headers: bearer(tok), payload: { senhaAtual, novaSenha } });
      expect((await trocar('errada-123456', 'minha-senha-nova-1')).statusCode).toBe(400);
      // Não pode "definir" a própria provisória
      const repetida = await trocar('provisoria-segura-123', 'provisoria-segura-123');
      expect(repetida.statusCode).toBe(400);
      expect(repetida.json().error).toContain('provisória');

      const ok = await trocar('provisoria-segura-123', 'minha-senha-nova-1');
      expect(ok.statusCode).toBe(200);
      const tokNovo = ok.json().token;
      const meDepois = await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(tokNovo) });
      expect(meDepois.json().user.trocarSenha).toBe(false);
      expect((await app.inject({ method: 'GET', url: '/api/campaigns', headers: bearer(tokNovo) })).statusCode).toBe(200);

      // A provisória não serve mais para essa conta; a senha nova sim
      expect((await login(NOVO, 'provisoria-segura-123')).statusCode).toBe(401);
      expect((await login(NOVO, 'minha-senha-nova-1')).statusCode).toBe(200);
      expect(precisaTrocarSenha({ passwordHash: (await prisma.user.findUniqueOrThrow({ where: { id: novo.id } })).passwordHash })).toBe(false);
    } finally {
      env.adminInitialPassword = prevProv;
      await prisma.user.deleteMany({ where: { email: NOVO } });
    }
  });

  it('sem ADMIN_INITIAL_PASSWORD (ou fraca em produção) ninguém entra pela senha provisória', async () => {
    const prevProv = env.adminInitialPassword;
    const NOVO = 'sem.provisoria@exemplo.com';
    try {
      await criarUsuarioNoBanco({ name: 'Sem Provisória', email: NOVO });
      env.adminInitialPassword = '';
      expect(matchesProvisionalPassword('')).toBe(false);
      expect((await login(NOVO, 'qualquer-senha')).statusCode).toBe(401);

      env.adminInitialPassword = 'curta-1234';
      expect(matchesProvisionalPassword('curta-1234')).toBe(true);
      env.isProduction = true;
      expect(matchesProvisionalPassword('curta-1234')).toBe(false);
    } finally {
      env.isProduction = false;
      env.adminInitialPassword = prevProv;
      await prisma.user.deleteMany({ where: { email: NOVO } });
    }
  });

  it('usuário removido perde o acesso na hora', async () => {
    await app.inject({ method: 'DELETE', url: `/api/users/${opId}`, headers: bearer(adminToken) });
    const me = await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(opToken) });
    expect(me.statusCode).toBe(401);
  });

  it('operador opera envios, mas não mexe em equipe, Chatwoot, canais nem exclusões', async () => {
    const op = bearer(opToken);
    const forbidden: Array<[string, string]> = [
      ['GET', '/api/users'],
      ['DELETE', `/api/users/${opId}`],
      ['POST', '/api/whatsapp/chatwoot/inboxes'],
      ['POST', '/api/whatsapp/chatwoot/test'],
      ['POST', '/api/whatsapp/mock'],
      ['DELETE', '/api/whatsapp/canal'],
      ['POST', '/api/senders'],
      ['PATCH', '/api/senders/default'],
      ['DELETE', '/api/senders/x'],
      ['DELETE', '/api/campaigns/x'],
      ['POST', '/api/demo/reset'],
      ['DELETE', '/api/contacts/5511999000001/opt-out'],
      ['DELETE', '/api/contacts/5511999000001'],
      ['PATCH', '/api/automations/boas_vindas'],
      ['POST', '/api/templates'],
      ['PATCH', '/api/templates/volte_sempre_pos_atendimento'],
      ['DELETE', '/api/templates/volte_sempre_pos_atendimento'],
      ['GET', '/api/audit-logs'],
    ];
    for (const [method, url] of forbidden) {
      const res = await app.inject({ method: method as any, url, headers: op, payload: {} });
      expect(res.statusCode, `${method} ${url}`).toBe(403);
    }

    for (const url of ['/api/campaigns', '/api/senders', '/api/contacts/opt-out', '/api/templates', '/api/config']) {
      expect((await app.inject({ method: 'GET', url, headers: op })).statusCode, url).toBe(200);
    }
  });

  it('config: admin vê a URL do webhook com o segredo mascarado; operador não vê nada', async () => {
    const prev = env.chatwootWebhookSecret;
    env.chatwootWebhookSecret = 'segredo-de-teste-123';
    try {
      const admin = (await app.inject({ method: 'GET', url: '/api/config', headers: bearer(adminToken) })).json();
      expect(admin).toMatchObject({ demoMode: env.demoMode, webhookSecretConfigurado: true });
      expect(admin.webhookUrl).toMatch(/\/api\/webhooks\/chatwoot\?secret=•+$/);
      expect(JSON.stringify(admin)).not.toContain('segredo-de-teste-123');
      const op = (await app.inject({ method: 'GET', url: '/api/config', headers: bearer(opToken) })).json();
      expect(op.webhookUrl).toBeUndefined();
      expect(op.webhookSecretConfigurado).toBeUndefined();
      expect(op).toHaveProperty('janelaEnvio');
    } finally {
      env.chatwootWebhookSecret = prev;
    }
  });

  it('admin pode remover outro admin quando há mais de um, e o papel vale na hora (sem novo login)', async () => {
    await prisma.user.update({ where: { id: opId }, data: { role: 'admin' } });
    // O token do operador foi emitido como "operator", mas o papel é lido do banco a cada requisição.
    expect((await app.inject({ method: 'GET', url: '/api/users', headers: bearer(opToken) })).statusCode).toBe(200);

    const del = await app.inject({ method: 'DELETE', url: `/api/users/${opId}`, headers: bearer(adminToken) });
    expect(del.statusCode).toBe(200);
  });

  it('cobre requireAdmin sem autenticação, JWT sem iat após troca de senha, payloads vazios e config sem secret', async () => {
    // requireAdmin sem header Authorization -> requireAuth responde 401 e requireAdmin retorna reply.sent
    const unauthAdmin = await app.inject({ method: 'GET', url: '/api/users' });
    expect(unauthAdmin.statusCode).toBe(401);

    // POST /api/auth/password sem body (request.body undefined)
    expect(
      (await app.inject({ method: 'POST', url: '/api/auth/password', headers: bearer(opToken) })).statusCode
    ).toBe(400);

    // JWT assinado sem campo iat quando usuário já possui senhaAlteradaEm -> recusado (iat ?? 0)
    await prisma.user.update({ where: { id: opId }, data: { senhaAlteradaEm: new Date() } });
    const noIatToken = jwt.sign(
      { userId: opId, email: OP_EMAIL, name: 'Op', role: 'operator', exp: Math.floor(Date.now() / 1000) + 3600 },
      env.jwtSecret,
      { noTimestamp: true, jwtid: 'sem-iat' }
    );
    expect(
      (await app.inject({ method: 'GET', url: '/api/auth/me', headers: bearer(noIatToken) })).statusCode
    ).toBe(401);

    // GET /api/config como admin com secret vazio -> retorna null
    const prev = env.chatwootWebhookSecret;
    env.chatwootWebhookSecret = '';
    try {
      const cfg = (await app.inject({ method: 'GET', url: '/api/config', headers: bearer(adminToken) })).json();
      expect(cfg.webhookSecretConfigurado).toBe(false);
      expect(cfg.webhookUrl).toMatch(/\/api\/webhooks\/chatwoot$/);
    } finally {
      env.chatwootWebhookSecret = prev;
    }
  });
});
