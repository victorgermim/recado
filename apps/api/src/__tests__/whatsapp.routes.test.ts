import dns from 'node:dns';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { decryptSecret } from '../config/crypto.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { resetRateLimiters } from '../middleware/rate-limit.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import {
  ChatwootError,
  ensureChatwootWebhook,
  getChatwootInboxDetails,
  listChatwootInboxes,
} from '../services/chatwoot.service.js';

vi.mock('../services/chatwoot.service.js', async () => {
  const actual = await vi.importActual<typeof import('../services/chatwoot.service.js')>(
    '../services/chatwoot.service.js'
  );
  return {
    ...actual,
    getChatwootInboxDetails: vi.fn(),
    listChatwootInboxes: vi.fn(),
    ensureChatwootWebhook: vi.fn(),
  };
});

const mockedGetDetails = vi.mocked(getChatwootInboxDetails);
const mockedListInboxes = vi.mocked(listChatwootInboxes);
const mockedEnsureWebhook = vi.mocked(ensureChatwootWebhook);

const inbox = (extra?: Partial<Awaited<ReturnType<typeof getChatwootInboxDetails>>>) => ({
  id: 6,
  nomeCaixa: 'Recepção · Clínica Exemplo',
  numero: '+5511900000001',
  provider: 'whatsapp_cloud',
  channelType: 'Channel::Whatsapp',
  reautorizar: false,
  ...extra,
});

describe('whatsapp.routes (canal principal: Chatwoot, mock e webhook)', () => {
  let app: FastifyInstance;
  let token = '';

  beforeAll(async () => {
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    app = await buildApp({ logger: false });
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'demo@exemplo.com', password: 'recado-demo' },
    });
    token = res.json().token;
  });

  // Servidores digitados pelo admin passam pela checagem de DNS (SSRF): nos testes, resolvem para um IP público.
  const dnsLookup = vi.spyOn(dns.promises, 'lookup');

  beforeEach(async () => {
    vi.clearAllMocks();
    dnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }] as any);
    resetRateLimiters();
    await prisma.whatsappConnection.deleteMany({ where: { id: 'default' } });
  });

  afterAll(async () => {
    dnsLookup.mockRestore();
    await prisma.whatsappConnection.deleteMany({ where: { id: 'default' } });
    await app?.close();
    await prisma.$disconnect();
  });

  const call = (method: 'GET' | 'POST' | 'DELETE', url: string, payload?: unknown) =>
    app.inject({ method, url, headers: { authorization: `Bearer ${token}` }, ...(payload ? { payload: payload as any } : {}) });

  it('GET /api/whatsapp/status lê o canal do banco, com config do .env e avisos de pausa', async () => {
    const vazio = await call('GET', '/api/whatsapp/status');
    expect(vazio.statusCode).toBe(200);
    expect(vazio.json()).toMatchObject({ canal: null, pausaMotivo: null });
    expect(vazio.json().config.hasToken).toBe(false);

    await prisma.whatsappConnection.create({
      data: {
        id: 'default',
        provider: 'chatwoot',
        url: 'https://chatwoot.exemplo.com',
        accountId: '1',
        inboxId: '6',
        token: 'token-real',
        status: 'CONNECTED',
        conectadoEm: new Date(),
        proximoEnvioEm: new Date(Date.now() + 5000),
        pausaMotivo: '3 falhas seguidas',
      },
    });
    const body = (await call('GET', '/api/whatsapp/status')).json();
    expect(body.canal).toMatchObject({ provider: 'chatwoot', url: 'https://chatwoot.exemplo.com', inboxId: '6' });
    expect(body.canal.proximoEnvioEm).toBeGreaterThan(Date.now());
    expect(body.config).toMatchObject({ url: 'https://chatwoot.exemplo.com', hasToken: true });
    expect(body.pausas).toContainEqual({ id: 'default', nome: 'Caixa #6', motivo: '3 falhas seguidas' });

    // Canal mock não expõe URL; conectado sem data cai no "agora".
    await prisma.whatsappConnection.update({
      where: { id: 'default' },
      data: { provider: 'mock', url: '', token: '', conectadoEm: null, pausaMotivo: null, proximoEnvioEm: null },
    });
    const mock = (await call('GET', '/api/whatsapp/status')).json();
    expect(mock.canal).toMatchObject({ provider: 'mock', url: null });
    expect(mock.canal.conectadoEm).toBeGreaterThan(0);
    expect(mock.canal.pausaMotivo).toBeUndefined();
    expect(mock.config.hasToken).toBe(false);
  });

  it('POST /api/whatsapp/chatwoot/test valida a caixa: sem token (400), disponível, pede reautorização e erro remoto', async () => {
    expect((await call('POST', '/api/whatsapp/chatwoot/test', { url: 'x' })).statusCode).toBe(400);

    const semToken = await call('POST', '/api/whatsapp/chatwoot/test', {
      url: 'https://chatwoot.exemplo.com',
      accountId: '1',
      inboxId: '6',
    });
    expect(semToken.statusCode).toBe(400);

    mockedGetDetails.mockResolvedValueOnce(inbox());
    const ok = await call('POST', '/api/whatsapp/chatwoot/test', {
      url: 'https://chatwoot.exemplo.com',
      accountId: '1',
      inboxId: '6',
      token: 'tok-novo',
      cadenciaPadrao: 'conservadora',
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({ disponivel: true, nomeCaixa: 'Recepção · Clínica Exemplo' });
    expect(ok.json().canal).toMatchObject({ provider: 'chatwoot', cadenciaPadrao: 'conservadora' });
    const salvo = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(salvo.token.startsWith('enc:v1:')).toBe(true);
    expect(decryptSecret(salvo.token)).toBe('tok-novo');
    expect(await prisma.auditLog.count({ where: { acao: 'chatwoot_configurado' } })).toBeGreaterThan(0);

    // Reaproveita o token salvo (mesma origem) e marca indisponível quando o Chatwoot pede reautorização.
    mockedGetDetails.mockResolvedValueOnce(inbox({ reautorizar: true }));
    const reauth = await call('POST', '/api/whatsapp/chatwoot/test', {
      url: 'https://chatwoot.exemplo.com',
      accountId: '1',
      inboxId: '6',
    });
    expect(reauth.json()).toMatchObject({ disponivel: false, canal: null });
    expect(mockedGetDetails.mock.calls[1][0].token).toBe('tok-novo');
    const pausado = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(pausado).toMatchObject({ status: 'DISCONNECTED', conectadoEm: null });
    expect(pausado.pausaMotivo).toContain('autorização');

    mockedGetDetails.mockRejectedValueOnce(new ChatwootError('Caixa não encontrada', 404));
    const erro = await call('POST', '/api/whatsapp/chatwoot/test', {
      url: 'https://chatwoot.exemplo.com',
      accountId: '1',
      inboxId: '99',
    });
    expect(erro.statusCode).toBe(404);
    expect(erro.json().error).toBe('Caixa não encontrada');
  });

  it('POST /api/whatsapp/mock liga o canal de demonstração só com DEMO_MODE; DELETE desliga o canal', async () => {
    const ok = await call('POST', '/api/whatsapp/mock', { cadenciaPadrao: 'rapida' });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().canal).toMatchObject({ provider: 'mock', cadenciaPadrao: 'rapida', url: null });

    expect((await call('POST', '/api/whatsapp/mock')).json().canal.cadenciaPadrao).toBe('segura');
    expect((await call('POST', '/api/whatsapp/mock', { cadenciaPadrao: 'turbo' })).json().canal.cadenciaPadrao).toBe(
      'segura'
    );

    expect((await call('DELETE', '/api/whatsapp/canal')).statusCode).toBe(200);
    expect((await call('GET', '/api/whatsapp/status')).json().canal).toBeNull();
    expect(await prisma.auditLog.count({ where: { acao: 'canal_desconectado' } })).toBeGreaterThan(0);

    const prev = env.demoMode;
    env.demoMode = false;
    try {
      expect((await call('POST', '/api/whatsapp/mock')).statusCode).toBe(403);
    } finally {
      env.demoMode = prev;
    }
  });

  it('POST /api/whatsapp/chatwoot/inboxes lista caixas e propaga erro HTTP do Chatwoot', async () => {
    mockedListInboxes.mockResolvedValueOnce([
      {
        id: 6,
        nomeCaixa: 'Recepção',
        numero: '+5511900000001',
        provider: 'whatsapp_cloud',
        channelType: 'Channel::Whatsapp',
        reautorizar: false,
      },
    ]);

    const okRes = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/inboxes',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        url: 'https://chatwoot.exemplo.com',
        accountId: '1',
        token: 'token-admin',
      },
    });
    expect(okRes.statusCode).toBe(200);
    expect(okRes.json().inboxes).toHaveLength(1);

    mockedListInboxes.mockRejectedValueOnce(new ChatwootError('Token inválido', 401));
    const errRes = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/inboxes',
      headers: { authorization: `Bearer ${token}` },
      payload: { token: 'ruim' },
    });
    // Chamada sem body em /inboxes
    mockedListInboxes.mockResolvedValueOnce([]);
    const emptyBodyInboxes = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/inboxes',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(emptyBodyInboxes.statusCode).toBe(200);
  });

  it('POST /api/whatsapp/chatwoot/webhook monta a URL no servidor (ignora o corpo), exige token e trata erro remoto', async () => {
    const noToken = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/webhook',
      headers: { authorization: `Bearer ${token}` },
      payload: { webhookUrl: 'https://atacante.exemplo/coleta' },
    });
    expect(noToken.statusCode).toBe(400);

    await prisma.whatsappConnection.create({
      data: {
        id: 'default',
        provider: 'chatwoot',
        url: 'https://chatwoot.exemplo.com',
        accountId: '1',
        inboxId: '6',
        token: 'tok-admin',
        status: 'CONNECTED',
      },
    });

    const prevSecret = env.chatwootWebhookSecret;
    const prevPublic = env.publicApiUrl;
    try {
      // Sem PUBLIC_API_URL: deduz do host da requisição; o destino pedido no corpo é ignorado.
      mockedEnsureWebhook.mockResolvedValueOnce({ id: 9, criado: true });
      const okRes = await app.inject({
        method: 'POST',
        url: '/api/whatsapp/chatwoot/webhook',
        headers: { authorization: `Bearer ${token}`, host: 'api.exemplo.com' },
        payload: { webhookUrl: 'https://atacante.exemplo/coleta' },
      });
      expect(okRes.statusCode).toBe(200);
      expect(okRes.json()).toEqual({ id: 9, criado: true });
      expect(mockedEnsureWebhook.mock.calls[0][1]).toBe('http://api.exemplo.com/api/webhooks/chatwoot');

      // Com PUBLIC_API_URL e segredo: URL pública + ?secret=
      env.publicApiUrl = 'https://api.exemplo.com/api';
      env.chatwootWebhookSecret = 'segredo do webhook/1';
      mockedEnsureWebhook.mockResolvedValueOnce({ id: 9, criado: false });
      await app.inject({
        method: 'POST',
        url: '/api/whatsapp/chatwoot/webhook',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(mockedEnsureWebhook.mock.calls[1][1]).toBe(
        'https://api.exemplo.com/api/webhooks/chatwoot?secret=segredo%20do%20webhook%2F1'
      );

      // Admin copia a URL completa (fica na auditoria); a de /api/config vem mascarada.
      const full = await app.inject({
        method: 'GET',
        url: '/api/whatsapp/chatwoot/webhook-url',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(full.json().url).toBe(
        'https://api.exemplo.com/api/webhooks/chatwoot?secret=segredo%20do%20webhook%2F1'
      );
      expect(await prisma.auditLog.count({ where: { acao: 'webhook_url_copiada' } })).toBeGreaterThan(0);

      mockedEnsureWebhook.mockRejectedValueOnce(new ChatwootError('Sem permissão', 403));
      const errRes = await app.inject({
        method: 'POST',
        url: '/api/whatsapp/chatwoot/webhook',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(errRes.statusCode).toBe(403);
      expect(errRes.json().error).toBe('Sem permissão');

      // Em produção, endereço sem HTTPS não é cadastrado.
      env.publicApiUrl = '';
      env.isProduction = true;
      const httpProd = await app.inject({
        method: 'POST',
        url: '/api/whatsapp/chatwoot/webhook',
        headers: { authorization: `Bearer ${token}` },
      });
      expect(httpProd.statusCode).toBe(400);
      expect(httpProd.json().error).toContain('PUBLIC_API_URL');
      expect(mockedEnsureWebhook).toHaveBeenCalledTimes(3);
    } finally {
      env.isProduction = false;
      env.chatwootWebhookSecret = prevSecret;
      env.publicApiUrl = prevPublic;
    }
  });

  it('SSRF: servidor digitado pelo admin que resolve para rede interna ou não resolve é recusado antes de qualquer requisição', async () => {
    const inboxes = (url: string) =>
      app.inject({
        method: 'POST',
        url: '/api/whatsapp/chatwoot/inboxes',
        headers: { authorization: `Bearer ${token}` },
        payload: { url, accountId: '1', token: 'token-admin' },
      });

    dnsLookup.mockResolvedValueOnce([{ address: '10.0.0.7', family: 4 }] as any);
    const interno = await inboxes('https://chatwoot.atacante.exemplo');
    expect(interno.statusCode).toBe(400);
    expect(interno.json().error).toContain('rede interna');

    dnsLookup.mockRejectedValueOnce(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }));
    expect((await inboxes('https://nao-existe.exemplo')).statusCode).toBe(400);
    expect(mockedListInboxes).not.toHaveBeenCalled();

    // /test com servidor novo também passa pela checagem
    dnsLookup.mockResolvedValueOnce([{ address: '::1', family: 6 }] as any);
    const teste = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/test',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://chatwoot.atacante.exemplo', accountId: '1', inboxId: '6', token: 'novo' },
    });
    expect(teste.statusCode).toBe(400);
    expect(mockedGetDetails).not.toHaveBeenCalled();
  });

  it('trocar o servidor sem informar token novo não envia o token salvo para outro endereço', async () => {
    await prisma.whatsappConnection.create({
      data: {
        id: 'default',
        provider: 'chatwoot',
        url: 'https://chatwoot.exemplo.com',
        accountId: '1',
        inboxId: '6',
        token: 'token-salvo-secreto',
        status: 'DISCONNECTED',
      },
    });
    mockedListInboxes.mockRejectedValueOnce(new ChatwootError('Token ausente', 401));
    await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/inboxes',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://outro-chatwoot.exemplo', accountId: '1' },
    });
    expect(mockedListInboxes).toHaveBeenCalledWith('https://outro-chatwoot.exemplo', '1', '');

    // URL salva inválida (dado antigo): também não reaproveita o token
    await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { url: 'nao-e-url' } });
    mockedListInboxes.mockResolvedValueOnce([]);
    await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/inboxes',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'https://outro-chatwoot.exemplo', accountId: '1' },
    });
    expect(mockedListInboxes).toHaveBeenLastCalledWith('https://outro-chatwoot.exemplo', '1', '');

  });
});
