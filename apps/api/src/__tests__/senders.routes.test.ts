import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { ChatwootError, getChatwootInboxDetails } from '../services/chatwoot.service.js';

vi.mock('../services/chatwoot.service.js', async () => {
  const actual = await vi.importActual<typeof import('../services/chatwoot.service.js')>(
    '../services/chatwoot.service.js'
  );
  return {
    ...actual,
    getChatwootInboxDetails: vi.fn(),
  };
});

const mockedInbox = vi.mocked(getChatwootInboxDetails);
function inbox(id: number, reautorizar = false, extra: Record<string, unknown> = {}) {
  return {
    id,
    nomeCaixa: `Canal ${id}`,
    numero: `+55119000000${id}`,
    provider: 'whatsapp_cloud',
    channelType: 'Channel::Whatsapp',
    reautorizar,
    ...extra,
  };
}

describe('canais de envio, contatos e pausa de envio', () => {
  let app: FastifyInstance;
  let token = '';
  const auth = () => ({ authorization: `Bearer ${token}` });

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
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

  beforeEach(async () => {
    mockedInbox.mockReset();
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({});
    await prisma.whatsappConnection.deleteMany({ where: { id: { not: 'default' } } });
    await prisma.whatsappConnection.upsert({
      where: { id: 'default' },
      update: {
        provider: 'chatwoot',
        url: 'https://chatwoot.exemplo.com',
        accountId: '1',
        inboxId: '6',
        token: 'token-principal',
        status: 'CONNECTED',
        ativo: true,
        pausaMotivo: null,
        proximoEnvioEm: null,
      },
      create: {
        id: 'default',
        provider: 'chatwoot',
        url: 'https://chatwoot.exemplo.com',
        accountId: '1',
        inboxId: '6',
        token: 'token-principal',
        status: 'CONNECTED',
      },
    });
  });

  afterAll(async () => {
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({});
    await prisma.whatsappConnection.deleteMany({ where: { id: { not: 'default' } } });
    await prisma.whatsappConnection.updateMany({
      where: { id: 'default' },
      data: { token: '', status: 'DISCONNECTED', conectadoEm: null },
    });
    await app?.close();
    await prisma.$disconnect();
  });

  it('cadastra número conectado, recusa duplicado e lista com enviadas hoje', async () => {
    mockedInbox.mockResolvedValueOnce(inbox(7));
    const created = await app.inject({
      method: 'POST',
      url: '/api/senders',
      headers: auth(),
      payload: { inboxId: '7', cadenciaPadrao: 'conservadora', limiteDiario: 800 },
    });
    expect(created.statusCode).toBe(201);
    expect(created.json().numero).toMatchObject({
      principal: false,
      inboxId: '7',
      status: 'CONNECTED',
      cadenciaPadrao: 'conservadora',
      limiteDiario: 800,
      enviadasHoje: 0,
      provider: 'chatwoot',
    });
    // Herda o Chatwoot e o token do número principal.
    expect(mockedInbox).toHaveBeenCalledWith(expect.objectContaining({ inboxId: '7', token: 'token-principal' }));

    const dup = await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: { inboxId: '7' } });
    expect(dup.statusCode).toBe(409);

    const list = (await app.inject({ method: 'GET', url: '/api/senders', headers: auth() })).json();
    expect(list.numeros.map((n: any) => [n.inboxId, n.principal])).toEqual([
      ['6', true],
      ['7', false],
    ]);

    const bad = await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: {} });
    expect(bad.statusCode).toBe(400);
  });

  it('caixa que pede reautorização nasce desconectada; refresh confere o provedor, mock e token do .env', async () => {
    mockedInbox.mockResolvedValueOnce(inbox(8, true, { numero: '' }));
    const created = (
      await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: { inboxId: '8' } })
    ).json().numero;
    expect(created).toMatchObject({ status: 'DISCONNECTED', numero: null });
    expect(created.pausaMotivo).toContain('autorização');

    mockedInbox.mockResolvedValueOnce(inbox(8, true, { numero: '' }));
    const still = await app.inject({ method: 'POST', url: `/api/senders/${created.id}/refresh`, headers: auth() });
    expect(still.json().numero).toMatchObject({ status: 'DISCONNECTED', numero: null });

    mockedInbox.mockResolvedValueOnce(inbox(8));
    const ok = await app.inject({ method: 'POST', url: `/api/senders/${created.id}/refresh`, headers: auth() });
    expect(ok.json().numero).toMatchObject({ status: 'CONNECTED', pausaMotivo: null, numero: '+551190000008' });

    // Já conectado: refresh mantém a data da conexão
    mockedInbox.mockResolvedValueOnce(inbox(8));
    expect(
      (await app.inject({ method: 'POST', url: `/api/senders/${created.id}/refresh`, headers: auth() })).json().numero
        .status
    ).toBe('CONNECTED');

    mockedInbox.mockRejectedValueOnce(new ChatwootError('fora', 502, { rede: true }));
    const err = await app.inject({ method: 'POST', url: `/api/senders/${created.id}/refresh`, headers: auth() });
    expect(err.statusCode).toBe(502);

    expect((await app.inject({ method: 'POST', url: '/api/senders/nao-existe/refresh', headers: auth() })).statusCode).toBe(404);
    mockedInbox.mockRejectedValueOnce(new ChatwootError('Inbox não encontrada', 404));
    const missing = await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: { inboxId: '99' } });
    expect(missing.statusCode).toBe(404);

    // Canal sem token (nem no .env) não consulta nada
    await prisma.whatsappConnection.update({ where: { id: created.id }, data: { token: '' } });
    const semToken = await app.inject({ method: 'POST', url: `/api/senders/${created.id}/refresh`, headers: auth() });
    expect(semToken.statusCode).toBe(400);

    // Canal mock: sempre disponível, sem chamar o Chatwoot
    await prisma.whatsappConnection.create({
      data: { id: 'mock-extra', provider: 'mock', url: '', accountId: '', inboxId: 'mock-2', token: '', nomeCaixa: 'Demo 2' },
    });
    const mock = await app.inject({ method: 'POST', url: '/api/senders/mock-extra/refresh', headers: auth() });
    expect(mock.json().numero).toMatchObject({ provider: 'mock', status: 'CONNECTED', nomeCaixa: 'Demo 2', numero: null });

    // Sem canal principal do Chatwoot, o cadastro usa o .env
    const prevTok = env.chatwootApiToken;
    const prevUrl = env.chatwootUrl;
    env.chatwootApiToken = 'tok-env';
    env.chatwootUrl = 'https://chatwoot.exemplo.com';
    try {
      await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { provider: 'mock' } });
      mockedInbox.mockResolvedValueOnce(inbox(15));
      const cloud = await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: { inboxId: '15' } });
      expect(cloud.statusCode).toBe(201);
      expect(mockedInbox).toHaveBeenLastCalledWith(expect.objectContaining({ token: 'tok-env', inboxId: '15' }));

      expect((await app.inject({ method: 'POST', url: '/api/senders', headers: auth() })).statusCode).toBe(400);
      expect(
        (await app.inject({ method: 'PATCH', url: `/api/senders/${created.id}`, headers: auth() })).statusCode
      ).toBe(200);
    } finally {
      env.chatwootApiToken = prevTok;
      env.chatwootUrl = prevUrl;
    }
  });

  it('liga/desliga, muda limite e retoma número pausado; remove extra mas não o principal', async () => {
    await prisma.whatsappConnection.update({
      where: { id: 'default' },
      data: { pausaMotivo: '3 falhas seguidas', proximoEnvioEm: new Date(Date.now() + 300_000), falhasSeguidas: 3 },
    });
    const patch = (id: string, payload: unknown) =>
      app.inject({ method: 'PATCH', url: `/api/senders/${id}`, headers: auth(), payload: payload as any });

    expect((await patch('default', { ativo: false })).json().numero.ativo).toBe(false);
    expect((await patch('default', { limiteDiario: 500 })).json().numero.limiteDiario).toBe(500);
    expect((await patch('default', { limiteDiario: null })).json().numero.limiteDiario).toBeNull();
    const resumed = (await patch('default', { retomar: true, ativo: true })).json().numero;
    expect(resumed).toMatchObject({ ativo: true, pausaMotivo: null, proximoEnvioEm: null });
    expect((await patch('default', { limiteDiario: 0 })).statusCode).toBe(400);
    expect((await patch('nao-existe', { ativo: true })).statusCode).toBe(404);

    expect((await app.inject({ method: 'DELETE', url: '/api/senders/default', headers: auth() })).statusCode).toBe(400);

    mockedInbox.mockResolvedValueOnce(inbox(10));
    const extra = (
      await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: { inboxId: '10' } })
    ).json().numero;
    await prisma.contact.create({ data: { telefone: '5511900001010', senderId: extra.id } });
    const del = await app.inject({ method: 'DELETE', url: `/api/senders/${extra.id}`, headers: auth() });
    expect(del.statusCode).toBe(200);
    // O cliente fica livre para outro canal.
    expect((await prisma.contact.findUniqueOrThrow({ where: { telefone: '5511900001010' } })).senderId).toBeNull();
    expect((await app.inject({ method: 'DELETE', url: `/api/senders/${extra.id}`, headers: auth() })).statusCode).toBe(404);

    // Número que nunca conectou (sem telefone): a auditoria registra a caixa
    await prisma.whatsappConnection.create({
      data: { id: 'sem-numero', provider: 'chatwoot', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '77', token: '', numero: null },
    });
    expect((await app.inject({ method: 'DELETE', url: '/api/senders/sem-numero', headers: auth() })).statusCode).toBe(200);
    expect(await prisma.auditLog.findFirst({ where: { acao: 'numero_removido', alvo: '77' } })).not.toBeNull();
  });

  it('exige Chatwoot configurado para cadastrar número', async () => {
    const prev = env.chatwootApiToken;
    env.chatwootApiToken = '';
    await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { token: '' } });
    try {
      const res = await app.inject({ method: 'POST', url: '/api/senders', headers: auth(), payload: { inboxId: '11' } });
      expect(res.statusCode).toBe(400);
    } finally {
      env.chatwootApiToken = prev;
    }
  });

  it('pausa e retoma campanha; remove linhas repetidas; já cria falha para quem pediu para sair', async () => {
    await prisma.contact.create({ data: { telefone: '5511999002002', optOut: true, optOutEm: new Date() } });
    const created = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: auth(),
      payload: {
        nome: 'Pausável',
        template: 'boas_vindas_checkin',
        mensagens: [
          { nome: 'Ana', telefone: '5511999002001', variaveis: ['Ana'] },
          { nome: 'Ana', telefone: '5511999002001', variaveis: ['Ana'] }, // linha repetida
          { nome: 'Rafa', telefone: '5511999002001', variaveis: ['Rafa'] }, // mesma família
          { nome: 'Saiu', telefone: '5511999002002', variaveis: ['Saiu'] },
        ],
      },
    });
    expect(created.statusCode).toBe(201);
    const camp = created.json().campanha;
    expect(camp.pausada).toBe(false);
    expect(camp.stats).toMatchObject({ total: 3, na_fila: 2, falhou: 1 });

    const paused = await app.inject({ method: 'POST', url: `/api/campaigns/${camp.id}/pause`, headers: auth() });
    expect(paused.json().campanha.pausada).toBe(true);
    const resumed = await app.inject({ method: 'POST', url: `/api/campaigns/${camp.id}/resume`, headers: auth() });
    expect(resumed.json().campanha.pausada).toBe(false);
    expect((await app.inject({ method: 'POST', url: '/api/campaigns/x/pause', headers: auth() })).statusCode).toBe(404);

    // "Reenviar pendentes" não devolve quem pediu para sair.
    const retry = await app.inject({ method: 'POST', url: `/api/campaigns/${camp.id}/retry-failed`, headers: auth() });
    expect(retry.json()).toEqual({ requeued: 0 });
  });

  it('lista, registra e libera pedidos de saída', async () => {
    const campId = 'cp-opt';
    await prisma.campaign.create({
      data: {
        id: campId,
        nome: 'Opt',
        templateNome: 'boas_vindas_checkin',
        mensagens: {
          create: [{ id: `${campId}-0`, nome: 'Pax', telefone: '5511999003003', variaveis: [], status: 'na_fila' }],
        },
      },
    });
    const add = await app.inject({
      method: 'POST',
      url: '/api/contacts/(11)%2099900-3003/opt-out',
      headers: auth(),
      payload: { motivo: 'Pediu por telefone' },
    });
    expect(add.json()).toMatchObject({ ok: true, telefone: '5511999003003', canceladas: 1 });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: `${campId}-0` } })).erroCodigo).toBe(470);

    const list = (await app.inject({ method: 'GET', url: '/api/contacts/opt-out', headers: auth() })).json();
    expect(list.total).toBe(1);
    expect(list.contatos[0]).toMatchObject({ telefone: '5511999003003', mensagem: 'Pediu por telefone' });

    const del = await app.inject({ method: 'DELETE', url: '/api/contacts/5511999003003/opt-out', headers: auth() });
    expect(del.statusCode).toBe(200);
    expect((await app.inject({ method: 'DELETE', url: '/api/contacts/5511999003003/opt-out', headers: auth() })).statusCode).toBe(404);
    expect((await app.inject({ method: 'POST', url: '/api/contacts/123/opt-out', headers: auth() })).statusCode).toBe(400);
    expect((await app.inject({ method: 'DELETE', url: '/api/contacts/123/opt-out', headers: auth() })).statusCode).toBe(400);

    // Registro sem body (motivo padrão) e contato optOut sem data/mensagem
    const noBodyOpt = await app.inject({
      method: 'POST',
      url: '/api/contacts/5511999003099/opt-out',
      headers: auth(),
    });
    expect(noBodyOpt.statusCode).toBe(200);
    await prisma.contact.update({
      where: { telefone: '5511999003099' },
      data: { optOutEm: null, optOutMensagem: null },
    });
    const listNulls = (await app.inject({ method: 'GET', url: '/api/contacts/opt-out', headers: auth() })).json();
    expect(listNulls.contatos.find((c: any) => c.telefone === '5511999003099')).toEqual({
      telefone: '5511999003099',
      nome: undefined,
      optOutEm: undefined,
      mensagem: undefined,
    });
  });

  it('webhook: "SAIR" marca opt-out e cancela a fila; resposta comum só registra a data', async () => {
    await prisma.campaign.create({
      data: {
        id: 'cp-wh2',
        nome: 'Webhook opt-out',
        templateNome: 'boas_vindas_checkin',
        mensagens: {
          create: [
            { id: 'cp-wh2-0', nome: 'Pax', telefone: '5511999004004', variaveis: [], status: 'enviado', conversaChatwoot: 900 },
            { id: 'cp-wh2-1', nome: 'Pax', telefone: '5511999004004', variaveis: [], status: 'na_fila' },
          ],
        },
      },
    });
    const post = (payload: any) => app.inject({ method: 'POST', url: '/api/webhooks/chatwoot', payload });

    await post({ event: 'message_created', message_type: 'incoming', content: 'Vou sair do hotel às 10h', conversation: { id: 900 } });
    let contato = await prisma.contact.findUniqueOrThrow({ where: { telefone: '5511999004004' } });
    expect(contato.optOut).toBe(false);
    expect(contato.ultimaRespostaEm).toBeInstanceOf(Date);

    await post({ event: 'message_created', message_type: 'incoming', content: 'SAIR', conversation: { id: 900 } });
    contato = await prisma.contact.findUniqueOrThrow({ where: { telefone: '5511999004004' } });
    expect(contato).toMatchObject({ optOut: true, optOutMensagem: 'SAIR' });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh2-1' } })).erroCodigo).toBe(470);

    // Número desconhecido (sem mensagem nossa) também fica registrado se pedir para sair.
    await post({
      event: 'message_created',
      message_type: 'incoming',
      content: 'Não quero receber mais mensagens',
      sender: { phone_number: '+55 11 99900-5005' },
    });
    expect((await prisma.contact.findUnique({ where: { telefone: '5511999005005' } }))?.optOut).toBe(true);

    // Caixa de outro número extra cadastrado é aceita; caixa desconhecida é ignorada.
    await prisma.whatsappConnection.create({
      data: { id: 'extra-wh', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '12', token: 't' },
    });
    const known = await post({ event: 'message_created', message_type: 'incoming', content: 'oi', inbox: { id: 12 } });
    expect(known.json()).toEqual({ ok: true });
    const unknown = await post({ event: 'message_created', message_type: 'incoming', content: 'oi', inbox: { id: 13 } });
    expect(unknown.json()).toEqual({ ignored: true });
  });
});
