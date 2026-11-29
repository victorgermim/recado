import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { resetRateLimiters } from '../middleware/rate-limit.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { addCount, emptyStats, getGlobalSummary, invalidateCampaignsSummaryCache } from '../routes/campaigns.routes.js';
import { extractWebhookMessageStatus, phoneVariants } from '../routes/webhooks.routes.js';

describe('campanhas paginadas, webhooks e modo produção', () => {
  let app: FastifyInstance;
  let token = '';

  const auth = () => ({ authorization: `Bearer ${token}` });

  async function seedCampaign(id: string, opts: { agendadaPara?: Date | null; criadaEm?: Date; statuses: string[] }) {
    await prisma.campaign.create({
      data: {
        id,
        nome: `Campanha ${id}`,
        canal: 'chatwoot',
        templateNome: 'boas_vindas_checkin',
        criadaEm: opts.criadaEm ?? new Date(),
        agendadaPara: opts.agendadaPara ?? null,
        mensagens: {
          create: opts.statuses.map((status, idx) => ({
            id: `${id}-${String(idx).padStart(4, '0')}`,
            nome: idx === 0 ? 'Mariana Souza' : `Cliente ${idx}`,
            telefone: `55739990${String(idx).padStart(5, '0')}`,
            variaveis: ['Pax'],
            status,
            ...(status === 'falhou'
              ? { erroCodigo: idx % 2 ? 131026 : 502, erroMotivo: idx % 2 ? 'Sem WhatsApp' : 'Timeout' }
              : {}),
          })),
        },
      },
    });
  }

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
    resetRateLimiters();
    invalidateCampaignsSummaryCache();
    await prisma.campaign.deleteMany({});
  });

  afterAll(async () => {
    await prisma.campaign.deleteMany({});
    await app?.close();
    await prisma.$disconnect();
  });

  it('GET /api/health informa o estado do worker pela batida no banco (com e sem registro) e buildApp padrão', async () => {
    await prisma.workerHeartbeat.deleteMany({ where: { id: 'dispatch' } });
    let body = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    expect(body.worker).toMatchObject({ ultimaBatida: null, ativo: false });

    const defaultLoggerApp = await buildApp();
    await defaultLoggerApp.close();

    await prisma.workerHeartbeat.upsert({
      where: { id: 'dispatch' },
      update: { batidaEm: new Date() },
      create: { id: 'dispatch', batidaEm: new Date() },
    });
    body = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    expect(body.worker.ativo).toBe(true);
    expect(body.role).toBe(env.appRole);

    await prisma.workerHeartbeat.update({
      where: { id: 'dispatch' },
      data: { batidaEm: new Date(Date.now() - 10 * 60_000) },
    });
    body = (await app.inject({ method: 'GET', url: '/api/health' })).json();
    expect(body.worker.ativo).toBe(false);
  });

  it('lista paginada vazia retorna stats vazios e addCount ignora status desconhecido', async () => {
    const emptyRes = (await app.inject({ method: 'GET', url: '/api/campaigns', headers: auth() })).json();
    expect(emptyRes).toMatchObject({ campanhas: [], total: 0 });

    const s = emptyStats();
    addCount(s, 'status_inexistente', 2);
    expect(s.total).toBe(2);
  });

  it('lista paginada traz contadores e resumo, sem carregar as mensagens', async () => {
    const future = new Date(Date.now() + 86_400_000);
    await seedCampaign('cp-a', { criadaEm: new Date(Date.now() - 3000), statuses: ['enviado', 'lido', 'falhou'] });
    await seedCampaign('cp-b', { criadaEm: new Date(Date.now() - 2000), statuses: ['respondido', 'na_fila'] });
    await seedCampaign('cp-c', { criadaEm: new Date(Date.now() - 1000), agendadaPara: future, statuses: ['na_fila', 'na_fila'] });

    const page1 = await app.inject({ method: 'GET', url: '/api/campaigns?page=1&limit=2', headers: auth() });
    expect(page1.statusCode).toBe(200);
    const body = page1.json();
    expect(body.total).toBe(3);
    expect(body.campanhas.map((c: any) => c.id)).toEqual(['cp-c', 'cp-b']);
    expect(body.campanhas[0].mensagens).toBeUndefined();
    expect(body.campanhas[1].stats).toMatchObject({ total: 2, respondido: 1, na_fila: 1, falhou: 0 });
    expect(body.resumo.agendadas).toEqual({ envios: 1, mensagens: 2 });
    expect(body.resumo.ativos).toMatchObject({ total: 5, enviado: 1, lido: 1, falhou: 1, respondido: 1, na_fila: 1 });

    const page2 = (await app.inject({ method: 'GET', url: '/api/campaigns?page=2&limit=2', headers: auth() })).json();
    expect(page2.campanhas.map((c: any) => c.id)).toEqual(['cp-a']);

    const bad = await app.inject({ method: 'GET', url: '/api/campaigns?limit=5000', headers: auth() });
    expect(bad.statusCode).toBe(400);

    // KPIs do topo: envio encerrado há mais de 30 dias não entra no resumo (mas continua na lista).
    await seedCampaign('cp-velho', {
      criadaEm: new Date(Date.now() - 45 * 86_400_000),
      statuses: ['lido', 'lido', 'respondido'],
    });
    const comVelho = (await app.inject({ method: 'GET', url: '/api/campaigns?limit=10', headers: auth() })).json();
    expect(comVelho.total).toBe(4);
    expect(comVelho.resumo.ativos).toMatchObject({ total: 5, lido: 1, respondido: 1 });
  });

  it('detalhe pagina mensagens, filtra por status e busca, e agrupa motivos de falha', async () => {
    await seedCampaign('cp-d', { statuses: ['falhou', 'falhou', 'falhou', 'lido', 'na_fila'] });

    const all = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?limit=2', headers: auth() })).json();
    expect(all.campanha.stats).toMatchObject({ total: 5, falhou: 3, lido: 1, na_fila: 1 });
    expect(all.mensagens).toHaveLength(2);
    expect(all.totalFiltrado).toBe(5);
    expect(all.campanha.temAgendamentoIndividual).toBe(false);
    expect(all.campanha.falhas).toEqual([
      { codigo: 502, motivo: 'Timeout', qtd: 2 },
      { codigo: 131026, motivo: 'Sem WhatsApp', qtd: 1 },
    ]);

    const failed = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?status=falhou', headers: auth() })).json();
    expect(failed.totalFiltrado).toBe(3);
    expect(failed.mensagens.every((m: any) => m.status === 'falhou')).toBe(true);
    expect(failed.mensagens[0].erro).toEqual({ codigo: 502, motivo: 'Timeout' });

    const byName = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?q=mariana', headers: auth() })).json();
    expect(byName.mensagens.map((m: any) => m.nome)).toEqual(['Mariana Souza']);

    const byPhone = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?q=9900-0003', headers: auth() })).json();
    expect(byPhone.totalFiltrado).toBe(1);

    const bad = await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?status=inventado', headers: auth() });
    expect(bad.statusCode).toBe(400);

    // Mensagem com variaveis não-array, agendadaPara, enviadaEm e falha sem erroCodigo/erroMotivo
    await prisma.campaignMessage.create({
      data: {
        id: 'cp-d-9999',
        campaignId: 'cp-d',
        nome: 'Sem Detalhe',
        telefone: '5511999099999',
        variaveis: 'texto-solto' as any,
        agendadaPara: new Date(),
        enviadaEm: new Date(),
        status: 'falhou',
        erroCodigo: null,
        erroMotivo: null,
      },
    });
    const extraDetail = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?q=Sem%20Detalhe', headers: auth() })).json();
    expect(extraDetail.mensagens[0].variaveis).toEqual([]);
    expect(extraDetail.mensagens[0].agendadaPara).toEqual(expect.any(Number));
    expect(extraDetail.mensagens[0].enviadaEm).toEqual(expect.any(Number));
    expect(extraDetail.campanha.falhas).toContainEqual({
      codigo: 0,
      motivo: 'Falha sem detalhe',
      qtd: 1,
    });

    // Erro com erroCodigo definido mas erroMotivo vazio na serialização individual
    await prisma.campaignMessage.update({
      where: { id: 'cp-d-9999' },
      data: { erroCodigo: 500, erroMotivo: '' },
    });
    const emptyMotivoDetail = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-d?q=Sem%20Detalhe', headers: auth() })).json();
    expect(emptyMotivoDetail.mensagens[0].erro).toEqual({ codigo: 500, motivo: '' });
  });

  it('aceita lista grande (acima do limite padrão de 1 MB do Fastify) em uma requisição', async () => {
    const mensagens = Array.from({ length: 6000 }, (_, i) => ({
      nome: `Cliente com nome comprido número ${i}`,
      telefone: `55739${String(90000000 + i)}`,
      variaveis: [`Cliente ${i}`, 'Pousada Exemplo', '28/11/2026', 'G3 1450'],
      checkin: '28/11/2026',
      checkout: '03/12/2026',
    }));
    const payload = { nome: 'Lista grande', template: 'boas_vindas_checkin', mensagens };
    expect(Buffer.byteLength(JSON.stringify(payload))).toBeGreaterThan(1024 * 1024);

    const res = await app.inject({ method: 'POST', url: '/api/campaigns', headers: auth(), payload });
    expect(res.statusCode).toBe(201);
    expect(res.json().campanha.stats).toMatchObject({ total: 6000, na_fila: 6000 });
    expect(await prisma.campaignMessage.count({ where: { campaignId: res.json().campanha.id } })).toBe(6000);
  });

  it('com o modo demo desligado, o envio fica na fila esperando o canal e as rotas de demonstração ficam bloqueadas', async () => {
    const prev = env.demoMode;
    env.demoMode = false;
    try {
      await prisma.whatsappConnection.updateMany({
        where: { id: 'default' },
        data: { status: 'DISCONNECTED', },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/api/campaigns',
        headers: auth(),
        payload: {
          nome: 'Produção sem WhatsApp',
          template: 'boas_vindas_checkin',
          mensagens: [{ nome: 'Pax', telefone: '5511999112233' }],
        },
      });
      expect(res.statusCode).toBe(201);
      const [msg] = await prisma.campaignMessage.findMany({ where: { campaignId: res.json().campanha.id } });
      expect(msg.status).toBe('na_fila');

      const reset = await app.inject({ method: 'POST', url: '/api/demo/reset', headers: auth(), payload: {} });
      expect(reset.statusCode).toBe(403);
      const simulate = await app.inject({
        method: 'POST',
        url: '/api/whatsapp/mock',
        headers: auth(),
        payload: {},
      });
      expect(simulate.statusCode).toBe(403);
    } finally {
      env.demoMode = prev;
    }
  });

  it('webhook: status só avança, resposta não vai para mensagem ainda na fila, filtra outra caixa', async () => {
    await prisma.whatsappConnection.upsert({
      where: { id: 'default' },
      update: { inboxId: '6' },
      create: { id: 'default', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '6', token: '' },
    });
    await prisma.campaign.create({
      data: {
        id: 'cp-wh',
        nome: 'Webhook',
        canal: 'chatwoot',
        templateNome: 'boas_vindas_checkin',
        mensagens: {
          create: [
            { id: 'cp-wh-0', nome: 'Lida', telefone: '5511990002100', variaveis: [], status: 'lido', wamid: 'cw-700-1', conversaChatwoot: 700 },
            { id: 'cp-wh-1', nome: 'Fila', telefone: '5511988001122', variaveis: [], status: 'na_fila', conversaChatwoot: 701 },
            { id: 'cp-wh-2', nome: 'Incerta', telefone: '5511977001122', variaveis: [], status: 'incerto', erroMotivo: 'confira', conversaChatwoot: 702 },
          ],
        },
      },
    });
    const post = (payload: any) => app.inject({ method: 'POST', url: '/api/webhooks/chatwoot', payload });

    // delivered atrasado não rebaixa "lido"
    await post({ event: 'message_updated', id: 1, status: 'delivered', conversation: { id: 700 } });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-0' } })).status).toBe('lido');

    // resposta de quem ainda está na fila é ignorada
    await post({ event: 'message_created', message_type: 'incoming', content: 'oi', conversation: { id: 701 } });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-1' } })).status).toBe('na_fila');

    // resposta confirma a mensagem incerta e limpa o aviso
    await post({ event: 'message_created', message_type: 'incoming', content: 'recebi', conversation: { id: 702 } });
    const incerta = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-2' } });
    expect(incerta).toMatchObject({ status: 'respondido', resposta: 'recebi', erroMotivo: null });

    // número antigo sem o nono dígito casa com o telefone cadastrado com 9
    await post({
      event: 'message_created',
      message_type: 'incoming',
      content: 'confirmado',
      sender: { phone_number: '+55 11 9000-2100' },
    });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-0' } })).resposta).toBe('confirmado');

    // evento de outra caixa do Chatwoot é ignorado
    const other = await post({
      event: 'message_created',
      message_type: 'incoming',
      content: 'outra caixa',
      inbox: { id: 99 },
      conversation: { id: 700 },
    });
    expect(other.json()).toEqual({ ignored: true });
    // evento sem body e message_updated com status não mapeado
    const noBody = await app.inject({ method: 'POST', url: '/api/webhooks/chatwoot' });
    expect(noBody.json()).toEqual({ ignored: true });
    const unknownStatus = await post({
      event: 'message_updated',
      id: 1,
      status: 'queued',
      conversation: { id: 700 },
    });
    expect(unknownStatus.json()).toEqual({ ok: true });

    // Formato do Chatwoot: status aninhado em conversation.messages[] ou last_non_activity_message
    await prisma.campaignMessage.createMany({
      data: [
        {
          id: 'cp-wh-3',
          campaignId: 'cp-wh',
          nome: 'Aninhada Lista',
          telefone: '5511999000301',
          variaveis: [],
          status: 'enviado',
          wamid: 'cw-703-55',
          conversaChatwoot: 703,
        },
        {
          id: 'cp-wh-4',
          campaignId: 'cp-wh',
          nome: 'Aninhada Last',
          telefone: '5511999000302',
          variaveis: [],
          status: 'enviado',
          wamid: 'prefixo-diferente-56',
          conversaChatwoot: 704,
        },
        {
          id: 'cp-wh-5',
          campaignId: 'cp-wh',
          nome: 'Falha Aninhada',
          telefone: '5511999000303',
          variaveis: [],
          status: 'enviado',
          wamid: 'cw-705-57',
          conversaChatwoot: 705,
        },
        {
          id: 'cp-wh-6',
          campaignId: 'cp-wh',
          nome: 'Falha Sem Motivo',
          telefone: '5511999000304',
          variaveis: [],
          status: 'enviado',
          erroMotivo: 'anterior',
          wamid: 'cw-706-58',
          conversaChatwoot: 706,
        },
      ],
    });

    // 1) status 'read' dentro de conversation.messages[] (sem body.status na raiz)
    await post({
      event: 'message_updated',
      id: 55,
      conversation: {
        id: 703,
        messages: [{ id: 10, status: 'sent' }, { id: 55, status: 'READ' }],
      },
    });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-3' } })).status).toBe('lido');

    // 2) status 'delivered' em last_non_activity_message + fallback por sufixo do wamid + conversation_id
    await post({
      event: 'message_updated',
      id: 56,
      conversation_id: 704,
      conversation: {
        messages: [{ id: 999, status: 'sent' }],
        last_non_activity_message: { id: 56, status: 'delivered' },
      },
    });
    expect((await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-4' } })).status).toBe('entregue');

    // 3) status 'failed' com external_error aninhado e sem external_error
    await post({
      event: 'message_updated',
      id: 57,
      conversation: {
        id: 705,
        messages: [
          { id: 57, status: 'failed', content_attributes: { external_error: ' Número bloqueado ' } },
        ],
      },
    });
    expect(await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-5' } })).toMatchObject({
      status: 'falhou',
      erroMotivo: 'Número bloqueado',
    });

    await post({
      event: 'message_updated',
      id: 58,
      status: 'failed',
      content_attributes: { external_error: '   ' },
      conversation: { id: 706 },
    });
    expect(await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-6' } })).toMatchObject({
      status: 'falhou',
      erroMotivo: 'anterior',
    });

    // 4) message_type numérico (0 = incoming) + message_updated sem status ou sem id/conversa
    await post({
      event: 'message_created',
      message_type: 0,
      content: 'Vi agora!',
      conversation_id: 704,
    });
    expect(await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-wh-4' } })).toMatchObject({
      status: 'respondido',
      resposta: 'Vi agora!',
    });

    await post({ event: 'message_updated', id: 58, conversation: { id: 706 } });
    await post({ event: 'message_updated', conversation: { id: 706 } });
    expect(extractWebhookMessageStatus({})).toEqual({ status: undefined, externalError: undefined });
  });

  it('POST /api/campaigns/:id/sync sincroniza envio existente e retorna 404 para inexistente', async () => {
    await seedCampaign('cp-sync', { statuses: ['enviado'] });
    const notFound = await app.inject({
      method: 'POST',
      url: '/api/campaigns/inexistente/sync',
      headers: auth(),
    });
    expect(notFound.statusCode).toBe(404);

    const ok = await app.inject({
      method: 'POST',
      url: '/api/campaigns/cp-sync/sync',
      headers: auth(),
    });
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toMatchObject({
      verificadas: 0,
      atualizadas: 0,
      campanha: expect.objectContaining({ id: 'cp-sync' }),
    });
  });

  it('resumo global: cache curto com single-flight absorve vários painéis abertos', async () => {
    const prev = env.summaryCacheMs;
    env.summaryCacheMs = 60_000;
    invalidateCampaignsSummaryCache();
    try {
      await seedCampaign('cp-cache', { statuses: ['lido'] });
      const now = new Date();
      // Duas chamadas ao mesmo tempo dividem a mesma consulta
      const [a, b] = await Promise.all([getGlobalSummary(now), getGlobalSummary(now)]);
      expect(b).toBe(a);
      expect(a.ativos.total).toBe(1);

      // Dado novo gravado direto no banco: dentro do TTL ainda vale o cache
      await seedCampaign('cp-cache-2', { statuses: ['lido', 'lido'] });
      const viaRota = (await app.inject({ method: 'GET', url: '/api/campaigns', headers: auth() })).json();
      expect(viaRota.resumo.ativos.total).toBe(1);

      // Mudança feita pela API invalida o cache
      invalidateCampaignsSummaryCache();
      expect((await getGlobalSummary(new Date())).ativos.total).toBe(3);
    } finally {
      env.summaryCacheMs = prev;
      invalidateCampaignsSummaryCache();
    }
  });

  it('sincronizar um envio que trouxe resposta invalida o resumo do topo', async () => {
    await prisma.whatsappConnection.upsert({
      where: { id: 'default' },
      update: { provider: 'chatwoot', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '6', token: 'tok-sync' },
      create: { id: 'default', url: 'https://chatwoot.exemplo.com', accountId: '1', inboxId: '6', token: 'tok-sync' },
    });
    const enviadaEm = new Date(Date.now() - 60_000);
    await prisma.campaign.create({
      data: {
        id: 'cp-sync-resp',
        nome: 'Sync com resposta',
        canal: 'chatwoot',
        templateNome: 'boas_vindas_checkin',
        mensagens: {
          create: [
            {
              id: 'cp-sync-resp-0',
              nome: 'Respondeu',
              telefone: '5511999550001',
              variaveis: [],
              status: 'enviado',
              enviadaEm,
              conversaChatwoot: 880,
            },
          ],
        },
      },
    });
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          payload: [{ id: 5, message_type: 0, content: 'Obrigado!', created_at: Math.floor(Date.now() / 1000) }],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    try {
      const res = await app.inject({ method: 'POST', url: '/api/campaigns/cp-sync-resp/sync', headers: auth() });
      expect(res.json()).toMatchObject({ verificadas: 1, atualizadas: 1 });
      expect(res.json().campanha.stats.respondido).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('gera variações do telefone com e sem o nono dígito', () => {
    expect(phoneVariants('+55 (11) 99000-2100').sort()).toEqual(['551190002100', '5511990002100']);
    expect(phoneVariants('551190002100').sort()).toEqual(['551190002100', '5511990002100']);
    expect(phoneVariants('+1 555 0100')).toEqual(['15550100']);
    expect(phoneVariants('')).toEqual([]);
  });

  it('cancela só o que ainda está na fila e registra quem cancelou', async () => {
    await seedCampaign('cp-cancel', { statuses: ['enviado', 'na_fila', 'na_fila', 'falhou'] });
    const res = await app.inject({ method: 'POST', url: '/api/campaigns/cp-cancel/cancel', headers: auth() });
    expect(res.statusCode).toBe(200);
    expect(res.json().cancelados).toBe(2);
    expect(res.json().campanha.stats).toMatchObject({ enviado: 1, na_fila: 0, cancelado: 2, falhou: 1 });

    const msgs = await prisma.campaignMessage.findMany({ where: { campaignId: 'cp-cancel', status: 'cancelado' } });
    expect(msgs.every((m) => m.erroMotivo?.startsWith('Cancelado por'))).toBe(true);

    // Cancelado não volta com "Reenviar pendentes" (a falha semeada é 131026, que também não volta).
    const retry = await app.inject({ method: 'POST', url: '/api/campaigns/cp-cancel/retry-failed', headers: auth() });
    expect(retry.json().requeued).toBe(0);
    expect(await prisma.campaignMessage.count({ where: { campaignId: 'cp-cancel', status: 'cancelado' } })).toBe(2);

    const again = await app.inject({ method: 'POST', url: '/api/campaigns/cp-cancel/cancel', headers: auth() });
    expect(again.json().cancelados).toBe(0);
    expect((await app.inject({ method: 'POST', url: '/api/campaigns/x/cancel', headers: auth() })).statusCode).toBe(404);
  });

  it('jornada adianta por etapa (boas_vindas separado de volte_sempre), informa aguardandoAgendamento e exporta tipo no CSV', async () => {
    const bvTime = new Date('2099-11-27T12:00:00Z');
    const vsTime = new Date('2099-12-04T13:00:00Z');
    await prisma.campaign.create({
      data: {
        id: 'cp-jornada',
        nome: 'Jornada Dezembro',
        canal: 'chatwoot',
        templateNome: 'boas_vindas_checkin',
        tipoAutomacao: 'jornada',
        agendadaPara: bvTime,
        mensagens: {
          create: [
            {
              id: 'cp-jornada-0',
              nome: 'Ana',
              telefone: '5511999000101',
              variaveis: ['Ana', 'Pousada Exemplo', '29/11/2099', 'G3'],
              tipo: 'boas_vindas',
              templateNome: 'boas_vindas_checkin',
              agendadaPara: bvTime,
              status: 'na_fila',
            },
            {
              id: 'cp-jornada-1',
              nome: 'Ana',
              telefone: '5511999000101',
              variaveis: ['Ana', 'Pousada Exemplo'],
              tipo: 'volte_sempre',
              templateNome: 'volte_sempre_pos_estadia',
              agendadaPara: vsTime,
              status: 'na_fila',
            },
          ],
        },
      },
    });

    // Detalhe inicial: tudo agendado no futuro, 1 por etapa
    let det = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-jornada', headers: auth() })).json();
    expect(det.campanha).toMatchObject({
      aguardandoAgendamento: true,
      adiantaveis: { boas_vindas: 1, volte_sempre: 1 },
      proximoEnvioEm: bvTime.getTime(),
    });

    // start-now sem etapa ou com etapa inválida em jornada -> 400
    const semTipo = await app.inject({
      method: 'POST',
      url: '/api/campaigns/cp-jornada/start-now',
      headers: auth(),
      payload: {},
    });
    expect(semTipo.statusCode).toBe(400);
    expect(semTipo.json().error).toContain('Boas-vindas ou Volte sempre');

    const tipoInvalido = await app.inject({
      method: 'POST',
      url: '/api/campaigns/cp-jornada/start-now',
      headers: auth(),
      payload: { tipo: 'invalido' },
    });
    expect(tipoInvalido.statusCode).toBe(400);

    // Adianta SOMENTE boas_vindas -> volte_sempre permanece agendada para dezembro
    const startBv = await app.inject({
      method: 'POST',
      url: '/api/campaigns/cp-jornada/start-now',
      headers: auth(),
      payload: { tipo: 'boas_vindas' },
    });
    expect(startBv.statusCode).toBe(200);

    const bvMsg = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-jornada-0' } });
    const vsMsg = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'cp-jornada-1' } });
    expect(bvMsg.agendadaPara).toBeNull();
    expect(vsMsg.agendadaPara).toEqual(vsTime);

    det = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-jornada', headers: auth() })).json();
    expect(det.campanha).toMatchObject({
      aguardandoAgendamento: false,
      adiantaveis: { boas_vindas: 0, volte_sempre: 1 },
    });

    // Assim que boas_vindas termina de sair, o envio volta para aguardandoAgendamento=true esperando o pós-checkout
    await prisma.campaignMessage.update({ where: { id: 'cp-jornada-0' }, data: { status: 'enviado' } });
    det = (await app.inject({ method: 'GET', url: '/api/campaigns/cp-jornada', headers: auth() })).json();
    expect(det.campanha).toMatchObject({
      aguardandoAgendamento: true,
      adiantaveis: { boas_vindas: 0, volte_sempre: 1 },
      proximoEnvioEm: vsTime.getTime(),
    });

    // Exportação CSV inclui coluna tipo e fuso de São Paulo (12:00Z -> 09:00 / 13:00Z -> 10:00)
    const csv = await app.inject({ method: 'GET', url: '/api/campaigns/cp-jornada/report.csv', headers: auth() });
    expect(csv.body).toContain('"tipo"');
    expect(csv.body).toContain('"Boas-vindas"');
    expect(csv.body).toContain('"Volte sempre"');
    expect(csv.body).toContain('04/12, 10:00');

    // Compatibilidade POST /api/campaigns com tipoAutomacao e com template customizado sem registro no banco
    const legada = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: auth(),
      payload: {
        campaigns: [
          {
            nome: 'Legada BV',
            template: 'boas_vindas_checkin',
            tipoAutomacao: 'boas_vindas',
            mensagens: [{ nome: 'Pax 1', telefone: '5511999000201', checkin: '10/01/2099' }],
          },
          {
            nome: 'Legada Custom',
            template: 'tpl_externo_sem_cadastro',
            mensagens: [{ nome: 'Pax 2', telefone: '5511999000202' }],
          },
        ],
      },
    });
    expect(legada.statusCode).toBe(201);
    const msgsLegadas = await prisma.campaignMessage.findMany({
      where: { campaignId: { in: legada.json().campanhas.map((c: any) => c.id) } },
      orderBy: { telefone: 'asc' },
    });
    expect(msgsLegadas[0].chaveDuplicata).toBe('5511999000201|2099-01-10||boas_vindas');
    expect(msgsLegadas[1].chaveDuplicata).toBe('5511999000202|||tpl_externo_sem_cadastro');
  });
});
