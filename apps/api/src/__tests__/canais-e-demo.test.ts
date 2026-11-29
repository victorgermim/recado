import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { channelFor, ChatwootChannel, envChatwootChannel, MockChannel } from '../channels/index.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import {
  DEMO_CHANNELS,
  demoPhone,
  ensureBaseUserAndConfigs,
  ensureDemoChannels,
  resetDemoCampaigns,
} from '../services/demo.service.js';
import { getChatwootInboxDetails } from '../services/chatwoot.service.js';
import { syncDispatchedMessages } from '../workers/dispatch.worker.js';

function json(body: unknown, status = 200) {
  return new Response(body === null ? '' : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

describe('adaptador de canal, dados de demonstração e casos de borda', () => {
  let app: FastifyInstance;
  let token = '';
  const auth = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    app = await buildApp({ logger: false });
    await app.ready();
    token = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'demo@exemplo.com', password: 'recado-demo' },
      })
    ).json().token;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({});
    await prisma.whatsappConnection.deleteMany({});
    await app?.close();
    await prisma.$disconnect();
  });

  it('channelFor escolhe mock ou Chatwoot; sem token ou URL não há canal; o .env vira canal de reserva', () => {
    expect(channelFor({ provider: 'mock', url: '', accountId: '', inboxId: 'm', token: '' })).toBeInstanceOf(MockChannel);
    expect(
      channelFor({ provider: 'chatwoot', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '6', token: 'tok' })
    ).toBeInstanceOf(ChatwootChannel);
    expect(channelFor({ provider: 'chatwoot', url: '', accountId: '1', inboxId: '6', token: 'tok' })).toBeNull();

    const prev = { url: env.chatwootUrl, token: env.chatwootApiToken };
    try {
      env.chatwootUrl = '';
      env.chatwootApiToken = '';
      expect(envChatwootChannel()).toBeNull();
      env.chatwootUrl = 'https://chatwoot.exemplo.com';
      env.chatwootApiToken = 'tok-env';
      expect(envChatwootChannel()).toBeInstanceOf(ChatwootChannel);
    } finally {
      env.chatwootUrl = prev.url;
      env.chatwootApiToken = prev.token;
    }
  });

  it('ChatwootChannel: describe usa a reautorização da caixa; conta vazia vira 1; resposta vazia não quebra', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json({ id: 6, name: 'Caixa', phone_number: '+5511900000001' }))
      .mockResolvedValueOnce(new Response('', { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);
    const channel = new ChatwootChannel({ url: 'https://chatwoot.exemplo.com', accountId: '', inboxId: '6', token: 't' });
    expect(await channel.describe()).toEqual({ nomeCaixa: 'Caixa', numero: '+5511900000001', state: 'open' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://chatwoot.exemplo.com/api/v1/accounts/1/inboxes/6');
    expect(await getChatwootInboxDetails({ url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '7', token: 't' })).toMatchObject({
      nomeCaixa: 'Caixa #7',
      reautorizar: false,
    });
    vi.unstubAllGlobals();
  });

  it('sincronização sem canal principal usa o .env; sem nada configurado, pula a conversa', async () => {
    await prisma.campaign.deleteMany({});
    await prisma.whatsappConnection.deleteMany({});
    await prisma.campaign.create({
      data: {
        id: 'sync-env',
        nome: 'Sync pelo .env',
        templateNome: 'boas_vindas_checkin',
        mensagens: {
          create: [
            { id: 'sync-env-0', nome: 'Ana', telefone: demoPhone(1), variaveis: [], status: 'enviado', enviadaEm: new Date(), conversaChatwoot: 77, wamid: 'cw-77-5' },
          ],
        },
      },
    });
    const prev = { url: env.chatwootUrl, token: env.chatwootApiToken };
    try {
      env.chatwootUrl = '';
      env.chatwootApiToken = '';
      expect(await syncDispatchedMessages({ campaignId: 'sync-env' })).toEqual({ verificadas: 0, atualizadas: 0 });

      env.chatwootUrl = 'https://chatwoot.exemplo.com';
      env.chatwootApiToken = 'tok-env';
      vi.stubGlobal('fetch', vi.fn().mockResolvedValue(json({ payload: [{ id: 5, message_type: 1, status: 'read', content: 'oi', created_at: 1 }] })));
      expect(await syncDispatchedMessages({ campaignId: 'sync-env' })).toEqual({ verificadas: 1, atualizadas: 1 });
      expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'sync-env-0' } })).status).toBe('lido');
    } finally {
      env.chatwootUrl = prev.url;
      env.chatwootApiToken = prev.token;
      vi.unstubAllGlobals();
    }
  });

  it('demonstração: cria canais mock, envios, clientes e reservas fictícios; não troca um Chatwoot configurado', async () => {
    await prisma.whatsappConnection.deleteMany({});
    await prisma.whatsappConnection.create({
      data: { id: 'default', provider: 'chatwoot', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '6', token: 'tok' },
    });
    const res = await app.inject({ method: 'POST', url: '/api/demo/reset', headers: auth(), payload: {} });
    expect(res.statusCode).toBe(200);

    const canais = await prisma.whatsappConnection.findMany({ orderBy: { id: 'asc' } });
    expect(canais.find((c) => c.id === 'default')?.provider).toBe('chatwoot');
    expect(canais.find((c) => c.id === DEMO_CHANNELS[1].id)).toMatchObject({ provider: 'mock', status: 'CONNECTED' });

    expect(await prisma.campaign.count()).toBe(5);
    const contatos = await prisma.contact.findMany({ where: { email: { endsWith: '@exemplo.com' } } });
    expect(contatos.length).toBeGreaterThan(300);
    expect(contatos.every((c) => c.telefone.startsWith('551190000'))).toBe(true);
    expect(await prisma.reserva.count({ where: { id: { startsWith: 'res-demo-' } } })).toBe(contatos.length);

    // Sem Chatwoot, o principal vira o canal mock
    await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { provider: 'mock' } });
    await ensureDemoChannels();
    expect((await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } })).nomeCaixa).toBe(
      DEMO_CHANNELS[0].nomeCaixa
    );
    expect(await new MockChannel({ nome: null, numero: null }).describe()).toMatchObject({ nomeCaixa: 'Canal de demonstração' });
  });

  it('em produção com DEMO_MODE, o admin de demonstração nasce com a senha conhecida (e o boot avisa)', async () => {
    const prev = { prod: env.isProduction, demo: env.demoMode, email: env.adminEmail };
    const admins = await prisma.user.findMany({ where: { role: 'admin' } });
    await prisma.user.updateMany({ where: { role: 'admin' }, data: { role: 'operator-temp' } });
    try {
      env.isProduction = true;
      env.demoMode = true;
      env.adminEmail = 'demo-prod@exemplo.com';
      await ensureBaseUserAndConfigs();
      const user = await prisma.user.findUniqueOrThrow({ where: { email: 'demo-prod@exemplo.com' } });
      expect(user.passwordHash).not.toBe('');
    } finally {
      env.isProduction = prev.prod;
      env.demoMode = prev.demo;
      env.adminEmail = prev.email;
      await prisma.user.deleteMany({ where: { email: 'demo-prod@exemplo.com' } });
      await prisma.user.updateMany({ where: { id: { in: admins.map((a) => a.id) } }, data: { role: 'admin' } });
    }
  });

  it('casos de borda das rotas: prévia inválida, canal sem nome e lista de caixas com corpo inválido', async () => {
    const preview = await app.inject({ method: 'POST', url: '/api/imports/preview', headers: auth(), payload: { nome: 1 } });
    expect(preview.statusCode).toBe(400);

    await prisma.whatsappConnection.create({
      data: { id: 'sem-nome', provider: 'mock', url: '', accountId: '', inboxId: 'mock-x', token: '', nomeCaixa: null },
    });
    const list = (await app.inject({ method: 'GET', url: '/api/senders', headers: auth() })).json();
    expect(list.numeros.find((n: any) => n.id === 'sem-nome').nomeCaixa).toBe('Caixa #mock-x');

    const inboxes = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/inboxes',
      headers: auth(),
      payload: { url: 123 },
    });
    expect(inboxes.statusCode).toBeGreaterThanOrEqual(400);
  });
});
