import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { sendAlert } from '../services/alerts.service.js';
import {
  ChatwootError,
  getChatwootConversationMessages,
  getChatwootInboxDetails,
  sendMessageViaChatwoot,
} from '../services/chatwoot.service.js';
import { MockChannel, resetMockChannelState } from '../channels/index.js';
import {
  AUTH_PAUSE_MS,
  cancelOptedOutMessages,
  countSentToday,
  countSentTodayBySender,
  monitorAllConnections,
  CIRCUIT_BREAKER_PAUSE_MS,
  classifySendError,
  getDispatchEngineStatus,
  MAX_TENTATIVAS,
  monitorConnection,
  notifyDispatch,
  recoverStaleSending,
  resetMaintenanceSchedule,
  runDispatchCycle,
  sendNextMessage,
  STALE_SENDING_MS,
  startDispatchEngine,
  stopDispatchEngine,
  syncDispatchedMessages,
  triggerBackgroundMaintenance,
} from '../workers/dispatch.worker.js';

vi.mock('../services/alerts.service.js', () => ({ sendAlert: vi.fn().mockResolvedValue(1) }));

vi.mock('../services/chatwoot.service.js', async () => {
  const actual = await vi.importActual<typeof import('../services/chatwoot.service.js')>(
    '../services/chatwoot.service.js'
  );
  return {
    ...actual,
    sendMessageViaChatwoot: vi.fn(),
    getChatwootInboxDetails: vi.fn(),
    getChatwootConversationMessages: vi.fn().mockResolvedValue([]),
  };
});

const mockedSend = vi.mocked(sendMessageViaChatwoot);
const mockedAlert = vi.mocked(sendAlert);
const mockedInbox = vi.mocked(getChatwootInboxDetails);
const mockedConvMessages = vi.mocked(getChatwootConversationMessages);

const SEC = 1000;
const T0 = new Date('2026-11-27T15:00:00.000Z'); // 12:00 em Brasília

function at(offsetMs: number) {
  return new Date(T0.getTime() + offsetMs);
}

let seq = 0;
async function createRealCampaign(opts: {
  cadencia?: string;
  agendadaPara?: Date | null;
  corpoCustomizado?: string | null;
  templateNome?: string;
  criadaEm?: Date;
  mensagens: Array<{ nome: string; telefone: string; agendadaPara?: Date | null; status?: string }>;
}) {
  const id = `cw-t-${Date.now()}-${seq++}`;
  await prisma.campaign.create({
    data: {
      id,
      nome: `Campanha ${id}`,
      canal: 'chatwoot',
      templateNome: opts.templateNome ?? 'boas_vindas_inicio',
      corpoCustomizado: opts.corpoCustomizado ?? null,
      cadencia: opts.cadencia ?? 'segura',
      criadaEm: opts.criadaEm ?? at(-60 * SEC),
      agendadaPara: opts.agendadaPara ?? null,
      mensagens: {
        create: opts.mensagens.map((m, idx) => ({
          id: `${id}-${String(idx).padStart(4, '0')}`,
          nome: m.nome,
          telefone: m.telefone,
          variaveis: [m.nome, 'Clínica Exemplo', '28/11', 'Sala 2'],
          agendadaPara: m.agendadaPara ?? null,
          status: m.status ?? 'na_fila',
        })),
      },
    },
  });
  return id;
}

async function messagesOf(campaignId: string) {
  return prisma.campaignMessage.findMany({ where: { campaignId }, orderBy: { id: 'asc' } });
}

async function resetConnection(data: Record<string, unknown> = {}) {
  const base = {
    provider: 'chatwoot',
    url: 'https://chatwoot.exemplo.com',
    accountId: '1',
    inboxId: '6',
    token: 'token-worker-teste',
    cadenciaPadrao: 'segura',
    nomeCaixa: 'Caixa Teste Worker',
    numero: '+5511900002100',
    status: 'CONNECTED',
    conectadoEm: at(-3600 * SEC),
    proximoEnvioEm: null,
    falhasSeguidas: 0,
    pausaMotivo: null,
    ativo: true,
    limiteDiario: null,
    ...data,
  };
  await prisma.whatsappConnection.upsert({
    where: { id: 'default' },
    update: base,
    create: { id: 'default', ...base },
  });
}

describe('dispatch.worker (fila no banco, cadência por número)', () => {
  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
  });

  beforeEach(async () => {
    mockedSend.mockReset();
    mockedInbox.mockReset();
    mockedAlert.mockClear();
    resetMockChannelState();
    env.sendWindow = null;
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({});
    await prisma.whatsappConnection.deleteMany({ where: { id: { not: 'default' } } });
    await resetConnection();
  });

  afterAll(async () => {
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({});
    await prisma.whatsappConnection.deleteMany({ where: { id: { not: 'default' } } });
    await prisma.whatsappConnection.updateMany({
      where: { id: 'default' },
      data: {
        token: '',
        status: 'DISCONNECTED',
        conectadoEm: null,
        proximoEnvioEm: null,
        falhasSeguidas: 0,
        pausaMotivo: null,
      },
    });
    await prisma.$disconnect();
  });

  it('envia uma mensagem por vez, grava wamid/conversa e só libera a próxima após a cadência', async () => {
    const campId = await createRealCampaign({
      cadencia: 'segura',
      mensagens: [
        { nome: 'Mariana', telefone: '5511900002100' },
        { nome: 'Carlos', telefone: '551190000-0102' },
      ],
    });
    mockedSend.mockResolvedValueOnce({ contactId: 10, conversaId: 501, mensagemId: 'cw-501-9001' });

    expect(await sendNextMessage('default', T0)).toEqual({
      resultado: 'enviado',
      mensagemId: `${campId}-0000`,
    });
    expect(mockedSend).toHaveBeenCalledWith(
      expect.objectContaining({ inboxId: '6', token: 'token-worker-teste' }),
      'Mariana',
      '5511900002100',
      expect.stringContaining('Mariana'),
      { contactId: null }
    );

    let msgs = await messagesOf(campId);
    expect(msgs[0]).toMatchObject({
      status: 'enviado',
      wamid: 'cw-501-9001',
      conversaChatwoot: 501,
      tentativas: 1,
      enviandoDesde: null,
    });
    expect(msgs[0].enviadaEm).toBeInstanceOf(Date);
    expect(msgs[1].status).toBe('na_fila');

    const conn = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    const gap = conn.proximoEnvioEm!.getTime() - T0.getTime();
    // Ritmo Normal: intervalo fixo de 10 s entre mensagens do mesmo canal.
    expect(gap).toBe(10 * SEC);

    // Logo em seguida: o número ainda está no intervalo da cadência.
    expect(await sendNextMessage('default', at(5 * SEC))).toEqual({ resultado: 'aguardando_cadencia' });
    expect(mockedSend).toHaveBeenCalledTimes(1);

    mockedSend.mockResolvedValueOnce({ contactId: 11, conversaId: 502, mensagemId: 'cw-502-9002' });
    expect((await sendNextMessage('default', at(31 * SEC))).resultado).toBe('enviado');
    msgs = await messagesOf(campId);
    expect(msgs[1]).toMatchObject({ status: 'enviado', conversaChatwoot: 502 });

    expect(await sendNextMessage('default', at(62 * SEC))).toEqual({ resultado: 'fila_vazia' });
  });

  it('duas campanhas no mesmo número dividem a cadência em vez de somar', async () => {
    const campA = await createRealCampaign({
      cadencia: 'rapida',
      criadaEm: at(-120 * SEC),
      mensagens: [{ nome: 'Ana', telefone: '5511999000001' }],
    });
    const campB = await createRealCampaign({
      cadencia: 'rapida',
      criadaEm: at(-60 * SEC),
      mensagens: [{ nome: 'Bruno', telefone: '5511999000002' }],
    });
    mockedSend.mockResolvedValue({ contactId: 1, conversaId: 1, mensagemId: 'cw-1-1' });

    expect((await sendNextMessage('default', T0)).resultado).toBe('enviado');
    expect(await sendNextMessage('default', at(1 * SEC))).toEqual({ resultado: 'aguardando_cadencia' });
    expect((await messagesOf(campA))[0].status).toBe('enviado');
    expect((await messagesOf(campB))[0].status).toBe('na_fila');

    expect((await sendNextMessage('default', at(11 * SEC))).resultado).toBe('enviado');
    expect((await messagesOf(campB))[0].status).toBe('enviado');
  });

  it('nunca envia a mesma mensagem duas vezes quando dois ciclos rodam ao mesmo tempo', async () => {
    await createRealCampaign({
      mensagens: [
        { nome: 'Pax 1', telefone: '5511999330001' },
        { nome: 'Pax 2', telefone: '5511999330002' },
      ],
    });
    mockedSend.mockResolvedValue({ contactId: 50, conversaId: 800, mensagemId: 'cw-800-1' });

    const results = await Promise.all([
      sendNextMessage('default', T0),
      sendNextMessage('default', T0),
      sendNextMessage('default', T0),
    ]);
    expect(results.filter((r) => r.resultado === 'enviado')).toHaveLength(1);
    expect(mockedSend).toHaveBeenCalledTimes(1);
  });

  it('erro transitório volta para a fila com espera crescente e vira falhou na última tentativa', async () => {
    const campId = await createRealCampaign({
      mensagens: [{ nome: 'Cliente Falha', telefone: '5511999110000' }],
    });
    const msgId = `${campId}-0000`;
    mockedSend.mockRejectedValue(new ChatwootError('Chatwoot indisponível', 503));

    // Tentativa 1
    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'nova_tentativa' });
    let msg = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: msgId } });
    expect(msg).toMatchObject({ status: 'na_fila', tentativas: 1, erroCodigo: 503 });
    expect(msg.proximaTentativaEm!.getTime()).toBe(T0.getTime() + 60 * SEC);

    // Antes da espera da nova tentativa, nada sai (mesmo com a cadência livre).
    expect(await sendNextMessage('default', at(45 * SEC))).toEqual({ resultado: 'fila_vazia' });

    // Tentativa 2 (2ª falha seguida, ainda não pausa o número)
    expect(await sendNextMessage('default', at(61 * SEC))).toMatchObject({ resultado: 'nova_tentativa' });
    msg = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: msgId } });
    expect(msg.tentativas).toBe(2);

    // Tentativa 3 = última: falhou de vez. 3ª falha seguida pausa o número.
    await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { proximoEnvioEm: null } });
    const t3 = at(10 * 60 * SEC);
    await prisma.campaignMessage.update({ where: { id: msgId }, data: { proximaTentativaEm: null } });
    expect(await sendNextMessage('default', t3)).toMatchObject({ resultado: 'falhou' });
    msg = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: msgId } });
    expect(msg).toMatchObject({ status: 'falhou', tentativas: MAX_TENTATIVAS, erroMotivo: 'Chatwoot indisponível' });

    const conn = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(conn.falhasSeguidas).toBe(3);
    expect(conn.pausaMotivo).toContain('falhas seguidas');
    expect(mockedAlert).toHaveBeenCalledWith(
      expect.objectContaining({ evento: 'numero_pausado', chave: 'default' })
    );
    expect(conn.proximoEnvioEm!.getTime()).toBe(t3.getTime() + CIRCUIT_BREAKER_PAUSE_MS);
  });

  it('erro permanente falha na hora e zera o contador de falhas do número', async () => {
    const campId = await createRealCampaign({
      mensagens: [{ nome: 'Contato Inválido', telefone: '5511999110011' }],
    });
    await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { falhasSeguidas: 2 } });
    mockedSend.mockRejectedValueOnce(new ChatwootError('Contato inválido', 422));

    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'falhou' });
    expect((await messagesOf(campId))[0]).toMatchObject({ status: 'falhou', erroCodigo: 422 });
    const conn = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(conn.falhasSeguidas).toBe(0);
  });

  it('token recusado devolve a mensagem sem gastar tentativa e pausa o número', async () => {
    const campId = await createRealCampaign({
      mensagens: [{ nome: 'Sem Token', telefone: '5511999110012' }],
    });
    mockedSend.mockRejectedValueOnce(new ChatwootError('Unauthorized', 401));

    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'numero_pausado' });
    expect((await messagesOf(campId))[0]).toMatchObject({ status: 'na_fila', tentativas: 0 });
    const conn = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(conn.pausaMotivo).toContain('token');
    expect(conn.proximoEnvioEm!.getTime()).toBe(T0.getTime() + AUTH_PAUSE_MS);
  });

  it('queda de conexão no passo final marca incerto e não reenvia sozinha', async () => {
    const campId = await createRealCampaign({
      mensagens: [{ nome: 'Talvez Enviado', telefone: '5511999110013' }],
    });
    mockedSend.mockRejectedValueOnce(
      new ChatwootError('socket hang up', 502, { rede: true, ambiguo: true })
    );

    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'incerto' });
    const [msg] = await messagesOf(campId);
    expect(msg.status).toBe('incerto');
    expect(msg.erroMotivo).toContain('confira no canal');

    expect(await sendNextMessage('default', at(60 * SEC))).toEqual({ resultado: 'fila_vazia' });
    expect(mockedSend).toHaveBeenCalledTimes(1);
  });

  it('erro genérico conta como transitório e usa corpoCustomizado; modelo sem texto falha sem enviar', async () => {
    const customId = await createRealCampaign({
      corpoCustomizado: 'Texto customizado para {{1}}!',
      mensagens: [{ nome: 'Beatriz', telefone: '5511999110099' }],
    });
    mockedSend.mockRejectedValueOnce(new Error('Falha desconhecida'));

    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'nova_tentativa' });
    expect(mockedSend).toHaveBeenCalledWith(
      expect.anything(),
      'Beatriz',
      '5511999110099',
      'Texto customizado para Beatriz!',
      { contactId: null }
    );
    expect((await messagesOf(customId))[0]).toMatchObject({ erroCodigo: 500, erroMotivo: 'Falha desconhecida' });

    await prisma.campaign.deleteMany({});
    const emptyId = await createRealCampaign({
      templateNome: 'modelo-que-nao-existe',
      mensagens: [{ nome: 'Sem Texto', telefone: '5511999110098' }],
    });
    mockedSend.mockClear();
    expect(await sendNextMessage('default', at(60 * SEC))).toMatchObject({ resultado: 'falhou' });
    expect(mockedSend).not.toHaveBeenCalled();
    expect((await messagesOf(emptyId))[0]).toMatchObject({ status: 'falhou', erroCodigo: 422 });
  });

  it('cada mensagem usa o próprio modelo e texto (lista com boas-vindas e volte-sempre juntos)', async () => {
    const campId = await createRealCampaign({
      corpoCustomizado: 'Texto da campanha {{1}}',
      mensagens: [
        { nome: 'Carla', telefone: '5511999110097' },
        { nome: 'Davi', telefone: '5511999110096' },
      ],
    });
    const [m1, m2] = await messagesOf(campId);
    await prisma.campaignMessage.update({
      where: { id: m1.id },
      data: { templateNome: 'volte_sempre_pos_atendimento', variaveis: ['Carla', 'Clínica Exemplo'] },
    });
    await prisma.campaignMessage.update({
      where: { id: m2.id },
      data: { templateNome: 'volte_sempre_pos_atendimento', corpoCustomizado: 'Só para {{1}}', variaveis: ['Davi'] },
    });
    mockedSend.mockResolvedValue({ messageId: 1, conversationId: 2, contactId: 3 } as any);

    await sendNextMessage('default', T0);
    const volteSempre = await prisma.template.findUniqueOrThrow({ where: { nome: 'volte_sempre_pos_atendimento' } });
    expect(mockedSend.mock.calls[0][3]).toBe(volteSempre.corpo.replace('{{1}}', 'Carla').replace('{{2}}', 'Clínica Exemplo').trim());
    await sendNextMessage('default', at(3600 * SEC));
    expect(mockedSend.mock.calls[1][3]).toBe('Só para Davi');
  });

  it('respeita agendamento da campanha, da mensagem e a janela de envio', async () => {
    await createRealCampaign({
      agendadaPara: at(3600 * SEC),
      mensagens: [{ nome: 'Aguardando Campanha', telefone: '5511999110001' }],
    });
    await createRealCampaign({
      mensagens: [{ nome: 'Aguardando Inicio', telefone: '5511999110002', agendadaPara: at(3600 * SEC) }],
    });

    expect(await sendNextMessage('default', T0)).toEqual({ resultado: 'fila_vazia' });
    expect(mockedSend).not.toHaveBeenCalled();

    // 15:00 UTC = 12:00 em Brasília: dentro de 08:00-20:00. 02:00 UTC = 23:00: fora.
    env.sendWindow = { inicio: '08:00', fim: '20:00' };
    expect(await sendNextMessage('default', new Date('2026-11-28T02:00:00.000Z'))).toEqual({
      resultado: 'fora_da_janela',
    });
  });

  it('não envia com canal desconectado, sem URL ou sem token', async () => {
    await createRealCampaign({ mensagens: [{ nome: 'Sem Conexão', telefone: '5511999110003' }] });
    const prevEnvToken = env.chatwootApiToken;
    env.chatwootApiToken = '';
    try {
      for (const data of [{ status: 'DISCONNECTED' }, { url: '' }, { token: '' }]) {
        await resetConnection(data);
        expect(await sendNextMessage('default', T0)).toEqual({ resultado: 'sem_conexao' });
      }
      await prisma.whatsappConnection.deleteMany({});
      expect(await sendNextMessage('default', T0)).toEqual({ resultado: 'sem_conexao' });
    } finally {
      env.chatwootApiToken = prevEnvToken;
    }
    expect(mockedSend).not.toHaveBeenCalled();
  });

  it('marca como incerto o envio esquecido em "enviando"', async () => {
    const campId = await createRealCampaign({
      mensagens: [
        { nome: 'Travado', telefone: '5511999440001', status: 'enviando' },
        { nome: 'Recente', telefone: '5511999440002', status: 'enviando' },
      ],
    });
    await prisma.campaignMessage.update({
      where: { id: `${campId}-0000` },
      data: { enviandoDesde: at(-STALE_SENDING_MS - SEC) },
    });
    await prisma.campaignMessage.update({
      where: { id: `${campId}-0001` },
      data: { enviandoDesde: at(-SEC) },
    });

    expect(await recoverStaleSending(T0)).toBe(1);
    const msgs = await messagesOf(campId);
    expect(msgs[0].status).toBe('incerto');
    expect(msgs[1].status).toBe('enviando');
  });

  it('monitora o canal no provedor: reautorização desconecta, disponível reconecta, 404 desconecta, rede não muda nada', async () => {
    const inbox = (reautorizar: boolean) => ({
      id: 6,
      nomeCaixa: 'Caixa',
      numero: '+55',
      provider: 'whatsapp_cloud',
      channelType: 'Channel::Whatsapp',
      reautorizar,
    });

    mockedInbox.mockResolvedValueOnce(inbox(true));
    expect(await monitorConnection('default', T0)).toBe('DISCONNECTED');
    expect(mockedAlert).toHaveBeenLastCalledWith(expect.objectContaining({ evento: 'numero_desconectado' }));
    let conn = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(conn.status).toBe('DISCONNECTED');
    expect(conn.pausaMotivo).toContain('não está disponível');

    mockedInbox.mockRejectedValueOnce(new ChatwootError('offline', 502, { rede: true }));
    expect(await monitorConnection('default', T0)).toBeNull();

    mockedInbox.mockResolvedValueOnce(inbox(false));
    expect(await monitorConnection('default', T0)).toBe('CONNECTED');
    conn = await prisma.whatsappConnection.findUniqueOrThrow({ where: { id: 'default' } });
    expect(conn).toMatchObject({ status: 'CONNECTED', pausaMotivo: null });

    mockedInbox.mockResolvedValueOnce(inbox(false));
    expect(await monitorConnection('default', T0)).toBe('CONNECTED');

    // Caixa apagada no Chatwoot (404) não volta sozinha: o canal sai do ar.
    mockedInbox.mockRejectedValueOnce(new ChatwootError('Not Found', 404));
    expect(await monitorConnection('default', T0)).toBe('DISCONNECTED');

    // Desconexão manual (conectadoEm nulo) não é monitorada; o canal mock está sempre disponível.
    await resetConnection({ conectadoEm: null, status: 'DISCONNECTED' });
    expect(await monitorConnection('default', T0)).toBeNull();
    await resetConnection({ provider: 'mock', url: '', token: '', status: 'DISCONNECTED' });
    expect(await monitorConnection('default', T0)).toBe('CONNECTED');
    expect(mockedInbox).toHaveBeenCalledTimes(5);
  });

  it('classifica erros de envio', () => {
    expect(classifySendError(new ChatwootError('x', 502, { rede: true, ambiguo: true })).tipo).toBe('ambiguo');
    expect(classifySendError(new ChatwootError('x', 403)).tipo).toBe('auth');
    expect(classifySendError(new ChatwootError('x', 429)).tipo).toBe('transitorio');
    expect(classifySendError(new ChatwootError('x', 408)).tipo).toBe('transitorio');
    expect(classifySendError(new ChatwootError('x', 404)).tipo).toBe('permanente');
    expect(classifySendError('string solta')).toMatchObject({ tipo: 'transitorio', codigo: 500 });
  });

  it('runDispatchCycle envia por todos os canais prontos', async () => {
    await createRealCampaign({ mensagens: [{ nome: 'Ciclo', telefone: '5511999550001' }] });
    mockedSend.mockResolvedValueOnce({ contactId: 1, conversaId: 9, mensagemId: 'cw-9-1' });
    const res = await runDispatchCycle(T0);
    expect(res.envios.default.resultado).toBe('enviado');
  });

  it('o laço do worker roda, grava a batida, atende notifyDispatch e para limpo', async () => {
    await prisma.workerHeartbeat.deleteMany({});
    mockedInbox.mockResolvedValue({
      id: 6,
      nomeCaixa: 'Caixa',
      numero: '+55',
      provider: 'whatsapp_cloud',
      channelType: 'Channel::Whatsapp',
      reautorizar: false,
    });
    const campId = await createRealCampaign({ mensagens: [{ nome: 'Laço', telefone: '5511999660001' }] });
    mockedSend.mockResolvedValue({ contactId: 1, conversaId: 10, mensagemId: 'cw-10-1' });

    expect(getDispatchEngineStatus().rodando).toBe(false);
    notifyDispatch(); // sem worker rodando: não faz nada

    const prevTick = env.dispatchTickMs;
    env.dispatchTickMs = 50;
    startDispatchEngine();
    startDispatchEngine(); // idempotente
    try {
      notifyDispatch();
      await vi.waitFor(
        async () => {
          expect((await messagesOf(campId))[0].status).toBe('enviado');
        },
        { timeout: 5000, interval: 50 }
      );
      notifyDispatch();
      await vi.waitFor(() => expect(getDispatchEngineStatus().saudavel).toBe(true), { timeout: 2000 });
      const beat = await prisma.workerHeartbeat.findUnique({ where: { id: 'dispatch' } });
      expect(beat?.batidaEm).toBeInstanceOf(Date);
      // Com o ciclo terminado, o próximo fica esperando num timer: parar precisa cancelá-lo.
      env.dispatchTickMs = 60_000;
      await new Promise((r) => setTimeout(r, 400));
    } finally {
      await stopDispatchEngine();
      env.dispatchTickMs = prevTick;
    }
    expect(getDispatchEngineStatus().rodando).toBe(false);
  });

  it('manutenção do Chatwoot roda à parte do laço de envio: uma por vez, na agenda certa, e falha sem derrubar nada', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const realFindMany = prisma.whatsappConnection.findMany.bind(prisma.whatsappConnection);
    let monitorCalls = 0;
    let liberar: () => void = () => {};
    const findSpy = vi.spyOn(prisma.whatsappConnection, 'findMany').mockImplementation(((args: any) => {
      if (!args?.where?.conectadoEm) return realFindMany(args);
      monitorCalls++;
      if (monitorCalls === 1) {
        // Primeira manutenção fica presa (Chatwoot lento)
        return new Promise((resolve) => {
          liberar = () => resolve(realFindMany(args) as any);
        });
      }
      if (monitorCalls === 3) return Promise.reject(new Error('chatwoot fora do ar'));
      if (monitorCalls === 4) return Promise.reject('falha em texto');
      return realFindMany(args);
    }) as any);

    try {
      resetMaintenanceSchedule();
      const t0 = Date.now();
      const emAndamento = triggerBackgroundMaintenance(new Date(t0), t0);
      expect(emAndamento).toBeInstanceOf(Promise);
      // Enquanto uma está em andamento, não começa outra
      expect(triggerBackgroundMaintenance(new Date(t0 + 120_000))).toBe(emAndamento);

      // Parar o motor espera a manutenção em andamento terminar
      let parou = false;
      const parando = stopDispatchEngine().then(() => {
        parou = true;
      });
      await new Promise((r) => setTimeout(r, 20));
      expect(parou).toBe(false);
      liberar();
      await parando;
      expect(parou).toBe(true);

      // Nada na hora (1s depois): não envia
      expect(triggerBackgroundMaintenance(new Date(t0 + 1000), t0 + 1000)).toBeNull();

      // 46s: só a sincronização de status (conexões são a cada 60s)
      await triggerBackgroundMaintenance(new Date(t0 + 46_000), t0 + 46_000);
      expect(monitorCalls).toBe(1);

      // 61s: só a conferência de conexões (a sincronização foi há 15s)
      await triggerBackgroundMaintenance(new Date(t0 + 61_000), t0 + 61_000);
      expect(monitorCalls).toBe(2);
      expect(warnSpy).not.toHaveBeenCalled();

      // 122s: as duas; a conferência falha (Error) e vai para o log sem derrubar o laço
      await triggerBackgroundMaintenance(new Date(t0 + 122_000), t0 + 122_000);
      expect(monitorCalls).toBe(3);
      expect(warnSpy).toHaveBeenLastCalledWith('[Dispatch] manutenção em segundo plano falhou:', 'chatwoot fora do ar');

      // 183s: as duas de novo; falha em texto também é tratada
      await triggerBackgroundMaintenance(new Date(t0 + 183_000), t0 + 183_000);
      expect(monitorCalls).toBe(4);
      expect(warnSpy).toHaveBeenLastCalledWith('[Dispatch] manutenção em segundo plano falhou:', 'falha em texto');
    } finally {
      findSpy.mockRestore();
      warnSpy.mockRestore();
    }
  });

  it('canal mock: envia pela fila sem rede e a sincronização traz entrega, leitura, resposta e opt-out', async () => {
    resetMockChannelState();
    await resetConnection({ provider: 'mock', url: '', token: '', accountId: '', inboxId: 'mock' });
    // Telefones escolhidos pelo resultado simulado (determinístico pelo telefone).
    const { mockOutcome } = await import('../channels/mock.channel.js');
    const pick = (outcome: string) => {
      for (let i = 0; i < 2000; i++) {
        const tel = `551190000${String(i).padStart(4, '0')}`;
        if (mockOutcome(tel) === outcome) return tel;
      }
      throw new Error(outcome);
    };
    const telLida = pick('lida');
    const telResposta = pick('respondida');
    const telSair = pick('opt_out');
    const telRecusada = pick('recusada');
    const campId = await createRealCampaign({
      cadencia: 'rapida',
      mensagens: [
        { nome: 'Lida', telefone: telLida },
        { nome: 'Resposta', telefone: telResposta },
        { nome: 'Sair', telefone: telSair },
        { nome: 'Recusada', telefone: telRecusada },
      ],
    });
    const agora = Date.now();
    for (let i = 0; i < 4; i++) {
      await sendNextMessage('default', new Date(agora + i * 3 * SEC));
    }
    expect(mockedSend).not.toHaveBeenCalled();
    let msgs = await messagesOf(campId);
    expect(msgs.map((m) => m.status)).toEqual(['enviado', 'enviado', 'enviado', 'falhou']);
    expect(msgs[0].wamid).toMatch(/^mock-\d+-\d+$/);
    expect(msgs[3]).toMatchObject({ erroCodigo: 400 });

    // Ainda no mesmo segundo: nada mudou no "provedor"
    expect(await syncDispatchedMessages({ campaignId: campId })).toMatchObject({ verificadas: 3, atualizadas: 0 });

    // Linha do tempo simulada: 40 s depois do envio, lidas e respondidas
    const futuro = vi.spyOn(Date, 'now').mockReturnValue(agora + 60 * SEC);
    try {
      const sync = await syncDispatchedMessages({ campaignId: campId, now: new Date(agora + 60 * SEC) });
      expect(sync.atualizadas).toBe(3);
    } finally {
      futuro.mockRestore();
    }
    msgs = await messagesOf(campId);
    expect(msgs[0].status).toBe('lido');
    expect(msgs[1].status).toBe('respondido');
    expect(msgs[2]).toMatchObject({ status: 'respondido', resposta: 'SAIR' });
    expect((await prisma.contact.findUniqueOrThrow({ where: { telefone: telSair } })).optOut).toBe(true);

    // describe() do mock e conversa desconhecida
    const mock = new MockChannel();
    expect(await mock.describe()).toEqual({ nomeCaixa: 'Canal de demonstração', numero: '', state: 'open' });
    expect(await mock.conversationMessages(1)).toEqual([]);
  });

  it('canal mock: só entregue não vira lido; mesma conversa para o mesmo telefone', async () => {
    resetMockChannelState();
    const { mockOutcome } = await import('../channels/mock.channel.js');
    let tel = '';
    for (let i = 0; i < 2000 && !tel; i++) {
      const t = `551190001${String(i).padStart(4, '0')}`;
      if (mockOutcome(t) === 'entregue') tel = t;
    }
    let clock = 1_000_000;
    const mock = new MockChannel({ nome: 'X', numero: '+55', now: () => clock, random: () => 0 });
    const a = await mock.send({ nome: 'A', telefone: tel, texto: 'oi' });
    const b = await mock.send({ nome: 'A', telefone: tel, texto: 'de novo' });
    expect(a.conversaId).toBe(b.conversaId);
    expect(a.conversaId).toBe(100_001);
    clock += 2 * SEC;
    expect((await mock.conversationMessages(a.conversaId)).map((m) => m.status)).toEqual(['sent', 'sent']);
    clock += 60 * SEC;
    expect((await mock.conversationMessages(a.conversaId)).map((m) => m.status)).toEqual(['delivered', 'delivered']);
  });

  describe('vários números', () => {
    async function addSender(id: string, data: Record<string, unknown> = {}) {
      await prisma.whatsappConnection.create({
        data: {
          id,
          provider: 'chatwoot',
          url: 'https://chatwoot.exemplo.com',
          accountId: '1',
          inboxId: `inbox-${id}`,
          token: 'token-worker-teste',
          cadenciaPadrao: 'segura',
          nomeCaixa: `Caixa ${id}`,
          status: 'CONNECTED',
          conectadoEm: at(-3600 * SEC),
          ...data,
        },
      });
    }

    it('cada número envia uma mensagem por ciclo, em paralelo, e o cliente fica preso ao número', async () => {
      await addSender('extra-1');
      const campId = await createRealCampaign({
        mensagens: [
          { nome: 'Ana', telefone: '5511999000101' },
          { nome: 'Bia', telefone: '5511999000102' },
          { nome: 'Caio', telefone: '5511999000103' },
        ],
      });
      mockedSend.mockImplementation(async (_cfg, nome) => ({
        contactId: nome === 'Ana' ? 1 : nome === 'Bia' ? 2 : 3,
        conversaId: 10,
        mensagemId: `cw-10-${nome}`,
      }));

      const res = await runDispatchCycle(T0);
      expect(Object.values(res.envios).map((e) => e.resultado)).toEqual(['enviado', 'enviado']);
      const msgs = await messagesOf(campId);
      const senders = msgs
        .filter((m) => m.status === 'enviado')
        .map((m) => m.senderId)
        .sort();
      expect(senders).toEqual(['default', 'extra-1']);
      expect(msgs.filter((m) => m.status === 'na_fila')).toHaveLength(1);

      const contatos = await prisma.contact.findMany({ orderBy: { telefone: 'asc' } });
      expect(contatos).toHaveLength(2);
      expect(contatos.every((c) => c.chatwootContactId && c.ultimoEnvioEm)).toBe(true);
    });

    it('respeita o número fixo do cliente e libera para outro se o dele cair', async () => {
      await addSender('extra-1');
      await prisma.contact.create({
        data: { telefone: '5511999000201', senderId: 'extra-1', chatwootContactId: 55 },
      });
      const campId = await createRealCampaign({
        mensagens: [{ nome: 'Fixa', telefone: '5511999000201' }],
      });
      mockedSend.mockResolvedValue({ contactId: 55, conversaId: 20, mensagemId: 'cw-20-1' });

      // O principal não pega o cliente do extra-1.
      expect(await sendNextMessage('default', T0)).toEqual({ resultado: 'fila_vazia' });

      // Com o extra-1 desconectado, o principal assume (e usa o contato em cache).
      await prisma.whatsappConnection.update({ where: { id: 'extra-1' }, data: { status: 'DISCONNECTED' } });
      expect((await sendNextMessage('default', at(SEC))).resultado).toBe('enviado');
      expect(mockedSend).toHaveBeenCalledWith(
        expect.anything(),
        'Fixa',
        '5511999000201',
        expect.any(String),
        { contactId: 55 }
      );
      expect((await messagesOf(campId))[0].senderId).toBe('default');
      const contato = await prisma.contact.findUniqueOrThrow({ where: { telefone: '5511999000201' } });
      expect(contato.senderId).toBe('default');
    });

    it('nunca envia para quem pediu para sair e marca a mensagem com o motivo', async () => {
      await prisma.contact.create({
        data: { telefone: '5511999000301', optOut: true, optOutEm: T0, optOutMensagem: 'SAIR' },
      });
      const campId = await createRealCampaign({
        mensagens: [
          { nome: 'Saiu', telefone: '5511999000301' },
          { nome: 'Ficou', telefone: '5511999000302' },
        ],
      });
      mockedSend.mockResolvedValue({ contactId: 1, conversaId: 1, mensagemId: 'cw-1-1' });

      expect((await sendNextMessage('default', T0)).resultado).toBe('enviado');
      expect(mockedSend).toHaveBeenCalledTimes(1);
      expect(mockedSend.mock.calls[0][1]).toBe('Ficou');

      expect(await cancelOptedOutMessages()).toBe(1);
      const saiu = (await messagesOf(campId))[0];
      expect(saiu).toMatchObject({ status: 'falhou', erroCodigo: 470 });
      expect(await cancelOptedOutMessages('5511999000302')).toBe(0);
    });

    it('campanha pausada não sai; número desligado não envia', async () => {
      const campId = await createRealCampaign({ mensagens: [{ nome: 'Pausa', telefone: '5511999000401' }] });
      await prisma.campaign.update({ where: { id: campId }, data: { pausada: true } });
      expect(await sendNextMessage('default', T0)).toEqual({ resultado: 'fila_vazia' });

      await prisma.campaign.update({ where: { id: campId }, data: { pausada: false } });
      await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { ativo: false } });
      expect(await sendNextMessage('default', T0)).toEqual({ resultado: 'desativado' });
      expect(mockedSend).not.toHaveBeenCalled();
    });

    it('para no limite diário do número e conta o dia no fuso de Brasília', async () => {
      await prisma.whatsappConnection.update({ where: { id: 'default' }, data: { limiteDiario: 1 } });
      await createRealCampaign({
        mensagens: [
          { nome: 'Um', telefone: '5511999000501' },
          { nome: 'Dois', telefone: '5511999000502' },
        ],
      });
      mockedSend.mockResolvedValue({ contactId: 1, conversaId: 1, mensagemId: 'cw-1-1' });

      const firstSend = new Date();
      expect((await sendNextMessage('default', firstSend)).resultado).toBe('enviado');
      expect(await countSentToday('default', firstSend)).toBe(1);
      expect(await countSentTodayBySender([], firstSend)).toEqual(new Map());
      expect((await countSentTodayBySender(['default', 'outro'], firstSend)).get('default')).toBe(1);
      expect(await sendNextMessage('default', new Date(firstSend.getTime() + 60 * SEC))).toEqual({
        resultado: 'limite_diario',
      });
      // No dia seguinte o contador zera.
      expect(await countSentToday('default', new Date(firstSend.getTime() + 36 * 3600 * SEC))).toBe(0);
    });

    it('limite diário cheio segura o cliente no canal dele; outro canal só assume se o dele pausar', async () => {
      await addSender('extra-1', { limiteDiario: 1 });
      await prisma.contact.create({ data: { telefone: '5511900000551', senderId: 'extra-1' } });
      await prisma.contact.create({ data: { telefone: '5511900000552', senderId: 'extra-1' } });
      const campId = await createRealCampaign({
        mensagens: [
          { nome: 'Cliente 1', telefone: '5511900000551' },
          { nome: 'Cliente 2', telefone: '5511900000552' },
        ],
      });
      mockedSend.mockResolvedValue({ contactId: 1, conversaId: 1, mensagemId: 'cw-1-1' });

      // extra-1 envia o 1º e atinge o limite do dia
      expect((await sendNextMessage('extra-1', T0)).resultado).toBe('enviado');
      expect((await sendNextMessage('extra-1', at(60 * SEC))).resultado).toBe('limite_diario');

      // O limite é teto de volume do canal: o default não "fura" o limite assumindo o cliente
      expect((await sendNextMessage('default', at(60 * SEC))).resultado).toBe('fila_vazia');

      // Se o canal do cliente pausar (falhas, token), outro canal ativo assume
      await prisma.whatsappConnection.update({ where: { id: 'extra-1' }, data: { pausaMotivo: '3 falhas seguidas' } });
      expect((await sendNextMessage('default', at(61 * SEC))).resultado).toBe('enviado');
      expect((await messagesOf(campId))[1].senderId).toBe('default');
    });

    it('monitora todos os números já conectados', async () => {
      await addSender('extra-1');
      await addSender('extra-novo', { conectadoEm: null, status: 'DISCONNECTED' });
      mockedInbox.mockResolvedValue({
        id: 6,
        nomeCaixa: 'Caixa',
        numero: '+55',
        provider: 'whatsapp_cloud',
        channelType: 'Channel::Whatsapp',
        reautorizar: false,
      });
      expect(await monitorAllConnections(T0)).toBe(2);
      expect(mockedInbox).toHaveBeenCalledTimes(2);
    });
  });

  describe('sincronização ativa de status e respostas no Chatwoot', () => {
    it('retorna zero quando não há mensagens pendentes de confirmação', async () => {
      expect(await syncDispatchedMessages()).toEqual({ verificadas: 0, atualizadas: 0 });
    });

    it('sincroniza lido, falha (com e sem detalhe), rotação sem mudança, respostas (com e sem opt-out) e tolera erros/falta de credencial', async () => {
      await prisma.whatsappConnection.create({
        data: {
          id: 'chip-sync',
          provider: 'chatwoot',
          url: 'https://chatwoot.exemplo.com',
          accountId: '1',
          inboxId: '12',
          token: 'tok-chip-sync',
          status: 'CONNECTED',
        },
      });
      await prisma.whatsappConnection.create({
        data: {
          id: 'chip-sem-url',
          provider: 'chatwoot',
          url: '',
          accountId: '',
          inboxId: '13',
          token: '',
          status: 'CONNECTED',
        },
      });

      const campId = await createRealCampaign({
        mensagens: [
          { nome: 'Leitura 1', telefone: '5511999100001', status: 'enviado' },
          { nome: 'Sem Mudança', telefone: '5511999100002', status: 'enviado' },
          { nome: 'Falha Detalhe', telefone: '5511999100003', status: 'enviado' },
          { nome: 'Falha Padrão', telefone: '5511999100004', status: 'incerto' },
          { nome: 'Resposta Comum', telefone: '5511999100005', status: 'enviado' },
          { nome: 'Resposta OptOut', telefone: '5511999100006', status: 'entregue' },
          { nome: 'Conversa Offline', telefone: '5511999100007', status: 'enviado' },
          { nome: 'Sem Credencial', telefone: '5511999100008', status: 'enviado' },
        ],
      });
      // Fila futura do contato 6 que deverá ser cancelada pelo opt-out na sincronização
      const campFila = await createRealCampaign({
        mensagens: [{ nome: 'Fila OptOut', telefone: '5511999100006', status: 'na_fila' }],
      });
      // Contato 5 já existente para cobrir ramo update do upsert sem opt-out
      await prisma.contact.create({ data: { telefone: '5511999100005', nome: 'Resposta Comum' } });

      const sentAt = at(-120 * SEC);
      const sentSec = Math.floor(sentAt.getTime() / 1000);
      // Mensagens 0 e 1 compartilham a mesma conversa (501) para exercitar o agrupamento
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0000` },
        data: { conversaChatwoot: 501, wamid: 'cw-501-10', enviadaEm: sentAt, senderId: 'chip-sync' },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0001` },
        data: { conversaChatwoot: 501, wamid: null, enviadaEm: null, senderId: 'chip-sync' },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0002` },
        data: { conversaChatwoot: 502, wamid: 'cw-502-20', enviadaEm: sentAt, senderId: null },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0003` },
        data: { conversaChatwoot: 503, wamid: 'cw-503-30', enviadaEm: sentAt },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0004` },
        data: { conversaChatwoot: 504, wamid: 'cw-504-40', enviadaEm: sentAt },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0005` },
        data: { conversaChatwoot: 505, wamid: 'cw-505-50', enviadaEm: sentAt },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0006` },
        data: { conversaChatwoot: 506, wamid: 'cw-506-60', enviadaEm: sentAt },
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0007` },
        data: { conversaChatwoot: 507, wamid: 'cw-507-70', enviadaEm: sentAt, senderId: 'chip-sem-url' },
      });

      const prevUrl = env.chatwootUrl;
      const prevAcc = env.chatwootAccountId;
      const prevTok = env.chatwootApiToken;
      env.chatwootUrl = '';
      env.chatwootAccountId = '';
      env.chatwootApiToken = '';

      try {
        mockedConvMessages.mockImplementation(async (_base, cid) => {
          if (cid === 501) {
            return [{ id: 10, status: 'read', messageType: 'outgoing', content: 'Oi', createdAt: sentSec }];
          }
          if (cid === 502) {
            return [
              {
                id: 20,
                status: 'failed',
                messageType: 'outgoing',
                content: 'Oi',
                createdAt: sentSec,
                externalError: 'Bloqueado na Meta',
              },
            ];
          }
          if (cid === 503) {
            return [{ id: 30, status: 'failed', messageType: 'outgoing', content: 'Oi', createdAt: sentSec }];
          }
          if (cid === 504) {
            return [
              { id: 41, messageType: 'incoming', content: 'Primeira', createdAt: sentSec + 5 },
              { id: 42, messageType: 'incoming', content: 'Mais recente!', createdAt: sentSec + 25 },
            ];
          }
          if (cid === 505) {
            return [{ id: 51, messageType: 'incoming', content: 'PARAR', createdAt: sentSec + 10 }];
          }
          throw new ChatwootError('Offline', 502);
        });

        const res = await syncDispatchedMessages({ campaignId: campId });
        // Conversa 506 lançou erro e conversa 507 não tinha URL/token -> 6 verificadas, 5 atualizadas (msg 1 sem mudança)
        expect(res).toEqual({ verificadas: 6, atualizadas: 5 });

        // Segunda passagem com URL no env mas sem token cobre o ramo `!token`
        env.chatwootUrl = 'https://chatwoot.exemplo.com';
        await syncDispatchedMessages({ limit: 5, now: T0 });
      } finally {
        env.chatwootUrl = prevUrl;
        env.chatwootAccountId = prevAcc;
        env.chatwootApiToken = prevTok;
        mockedConvMessages.mockReset().mockResolvedValue([]);
      }

      const msgs = await messagesOf(campId);
      expect(msgs[0]).toMatchObject({ status: 'lido', erroMotivo: null });
      expect(msgs[1]).toMatchObject({ status: 'enviado' });
      expect(msgs[2]).toMatchObject({ status: 'falhou', erroMotivo: 'Bloqueado na Meta' });
      expect(msgs[3]).toMatchObject({ status: 'falhou', erroMotivo: 'Falha reportada pelo provedor' });
      expect(msgs[4]).toMatchObject({ status: 'respondido', resposta: 'Mais recente!' });
      expect(msgs[5]).toMatchObject({ status: 'respondido', resposta: 'PARAR' });
      expect((await messagesOf(campFila))[0]).toMatchObject({ status: 'falhou', erroCodigo: 470 });
    });
  });

  describe('casos de borda do worker e resiliência do laço', () => {
    it('cobre avanço concorrente de webhook, circuit breaker na tentativa transitória e fallbacks de alerta/token', async () => {
      // 1. Webhook avança status para 'lido' durante sendMessageViaChatwoot -> advanced.count === 0
      await resetConnection({ cadenciaPadrao: '', nomeCaixa: null, numero: null });
      const campId = await createRealCampaign({
        cadencia: '',
        mensagens: [{ nome: 'Concorrente', telefone: '5511999008001' }],
      });
      await prisma.campaignMessage.update({
        where: { id: `${campId}-0000` },
        data: { variaveis: 'nao-array' as any },
      });
      mockedSend.mockImplementationOnce(async () => {
        await prisma.campaignMessage.update({
          where: { id: `${campId}-0000` },
          data: { status: 'lido' },
        });
        return { contactId: 7, conversaId: 70, mensagemId: 'cw-70-1' };
      });

      const res = await sendNextMessage('default', T0);
      expect(res.resultado).toBe('enviado');
      const updatedMsg = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: `${campId}-0000` } });
      expect(updatedMsg).toMatchObject({ status: 'lido', wamid: 'cw-70-1' });

      // 2. Erro transitório na 1ª tentativa da mensagem quando conexão já tinha 2 falhas -> retorna 'numero_pausado' e usa connectionId no título
      await resetConnection({ falhasSeguidas: 2, proximoEnvioEm: null, nomeCaixa: null, numero: null });
      const campId2 = await createRealCampaign({
        mensagens: [{ nome: 'PausaNaPrimeira', telefone: '5511999008002' }],
      });
      mockedSend.mockRejectedValueOnce(new ChatwootError('503 temp', 503));
      const pausedRes = await sendNextMessage('default', at(60 * SEC));
      expect(pausedRes.resultado).toBe('numero_pausado');
      expect((await messagesOf(campId2))[0].status).toBe('na_fila');

      // 3. monitorConnection sem token e com nomeCaixa/numero vazios nos alertas
      const prevTok = env.chatwootApiToken;
      env.chatwootApiToken = '';
      try {
        await resetConnection({ token: '', nomeCaixa: null, numero: null });
        expect(await monitorConnection('default', T0)).toBeNull();

        await resetConnection({ token: 'tok', nomeCaixa: null, numero: null, status: 'CONNECTED' });
        mockedInbox.mockResolvedValueOnce({
          id: 6,
          nomeCaixa: 'C',
          numero: '+55',
          provider: 'whatsapp_cloud',
          channelType: 'Channel::Whatsapp',
          reautorizar: true,
        });
        expect(await monitorConnection('default', T0)).toBe('DISCONNECTED');

        mockedInbox.mockResolvedValueOnce({
          id: 6,
          nomeCaixa: 'C',
          numero: '+55',
          provider: 'whatsapp_cloud',
          channelType: 'Channel::Whatsapp',
          reautorizar: false,
        });
        expect(await monitorConnection('default', T0)).toBe('CONNECTED');
      } finally {
        env.chatwootApiToken = prevTok;
      }

    });

    it('trata falhas inesperadas em runDispatchCycle e no laço engineTick (com envio travado recuperado)', async () => {
      const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
      const prevWindow = env.sendWindow;
      const prevDemo = env.demoMode;
      const prevTick = env.dispatchTickMs;

      try {
        // runDispatchCycle capturando rejeição inesperada (Error e string) em Promise.allSettled
        await prisma.whatsappConnection.create({
          data: {
            id: 'extra-err',
            provider: 'chatwoot',
            url: 'https://chatwoot.exemplo.com',
            accountId: '1',
            inboxId: '99',
            token: 'tok',
            status: 'CONNECTED',
            conectadoEm: T0,
          },
        });
        const findSpy = vi
          .spyOn(prisma.whatsappConnection, 'findUnique')
          .mockRejectedValueOnce(new Error('falha banco 1'))
          .mockRejectedValueOnce('falha string 2');
        const cycleRes = await runDispatchCycle(T0);
        expect(cycleRes.envios.default).toEqual({ resultado: 'erro', erro: 'falha banco 1' });
        expect(cycleRes.envios['extra-err']).toEqual({ resultado: 'erro', erro: 'falha string 2' });
        findSpy.mockRestore();

        // Laço recuperando envio travado -> emite sendAlert('envios_incertos'), trata erro em engineTick e para com ciclo em andamento
        const staleCamp = await createRealCampaign({
          mensagens: [{ nome: 'TravadoLaco', telefone: '5511999008099', status: 'enviando' }],
        });
        await prisma.campaignMessage.update({
          where: { id: `${staleCamp}-0000` },
          data: { enviandoDesde: new Date(Date.now() - STALE_SENDING_MS - 10_000) },
        });

        env.sendWindow = { inicio: '00:00', fim: '23:59' };
        env.demoMode = false;
        env.dispatchTickMs = 5000;
        mockedInbox.mockResolvedValue({
          id: 6,
          nomeCaixa: 'C',
          numero: '+55',
          provider: 'whatsapp_cloud',
          channelType: 'Channel::Whatsapp',
          reautorizar: false,
        });

        startDispatchEngine();
        await vi.waitFor(() => {
          expect(mockedAlert).toHaveBeenCalledWith(expect.objectContaining({ evento: 'envios_incertos' }));
        });

        // Aciona notifyDispatch enquanto timer de 5000ms está agendado (limpa timer e agenda imediato)
        const hbSpy = vi
          .spyOn(prisma. campaignMessage, 'findMany')
          .mockRejectedValueOnce(new Error('erro ciclo'))
          .mockRejectedValueOnce('erro texto');

        // Força erro no ciclo para cobrir catch de engineTick (Error e string) e stopDispatchEngine com cycleInFlight
        const listSpy = vi
          .spyOn(prisma.whatsappConnection, 'findMany')
          .mockRejectedValueOnce(new Error('erro ciclo 1'))
          .mockImplementationOnce(
            () =>
              new Promise((_, reject) => {
                setTimeout(() => reject('erro ciclo 2'), 30);
              }) as any
          );

        notifyDispatch();
        await vi.waitFor(() => {
          expect(getDispatchEngineStatus().ultimoErro).toBe('erro ciclo 1');
        });

        notifyDispatch();
        await new Promise((r) => setTimeout(r, 5));
        await stopDispatchEngine();
        expect(getDispatchEngineStatus().ultimoErro).toBe('erro ciclo 2');

        hbSpy.mockRestore();
        listSpy.mockRestore();

        // Reinicia com tick longo e para enquanto aguarda no timer ocioso (cobre clearTimeout no stopDispatchEngine)
        startDispatchEngine();
        await vi.waitFor(() => expect(getDispatchEngineStatus().saudavel).toBe(true));
        await new Promise((r) => setTimeout(r, 20));
        await stopDispatchEngine();
      } finally {
        await stopDispatchEngine();
        env.sendWindow = prevWindow;
        env.demoMode = prevDemo;
        env.dispatchTickMs = prevTick;
        warnSpy.mockRestore();
        logSpy.mockRestore();
      }
    });
  });
});
