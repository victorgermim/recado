import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  addOptOut,
  createSender,
  fetchOptOuts,
  fetchSenders,
  isMockSender,
  refreshSender,
  removeOptOut,
  removeSender,
  SENDER_SITUATION_LABELS,
  SENDERS_LEVEL_CLASS,
  senderHitDailyLimit,
  senderOptionLabel,
  senderPhoneLabel,
  senderSituation,
  senderStatusLine,
  sendersHealth,
  updateSender,
} from '../lib/senders';

describe('web/lib/senders', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('resume a situação do número na ordem do que importa', () => {
    const base = { status: 'CONNECTED', ativo: true, pausaMotivo: null };
    expect(senderSituation(base)).toBe('enviando');
    expect(senderSituation({ ...base, pausaMotivo: '3 falhas' })).toBe('pausado');
    expect(senderSituation({ ...base, ativo: false, pausaMotivo: 'x' })).toBe('desligado');
    expect(senderSituation({ ...base, status: 'DISCONNECTED', ativo: false })).toBe('desconectado');
    expect(Object.keys(SENDER_SITUATION_LABELS)).toHaveLength(4);
    expect(isMockSender({ provider: 'mock' })).toBe(true);
    expect(isMockSender({ provider: 'chatwoot' })).toBe(false);
  });

  it('chama as rotas de números e de opt-out com método e corpo certos', async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({}) });
    vi.stubGlobal('fetch', fetchMock);

    await fetchSenders();
    await createSender({ inboxId: '7', cadenciaPadrao: 'segura', limiteDiario: 800 });
    await updateSender('num-1', { ativo: false });
    await refreshSender('num-1');
    await removeSender('num-1');
    await fetchOptOuts();
    await addOptOut('5511900000001', 'pediu por telefone');
    await addOptOut('5511900000001');
    await removeOptOut('5511900000001');

    const calls = fetchMock.mock.calls.map(([url, init]) => [
      String(url).replace('http://localhost:3333/api', ''),
      init?.method ?? 'GET',
      init?.body ? JSON.parse(init.body) : undefined,
    ]);
    expect(calls).toEqual([
      ['/senders', 'GET', undefined],
      ['/senders', 'POST', { inboxId: '7', cadenciaPadrao: 'segura', limiteDiario: 800 }],
      ['/senders/num-1', 'PATCH', { ativo: false }],
      ['/senders/num-1/refresh', 'POST', {}],
      ['/senders/num-1', 'DELETE', undefined],
      ['/contacts/opt-out', 'GET', undefined],
      ['/contacts/5511900000001/opt-out', 'POST', { motivo: 'pediu por telefone' }],
      ['/contacts/5511900000001/opt-out', 'POST', {}],
      ['/contacts/5511900000001/opt-out', 'DELETE', undefined],
    ]);
  });

  it('rotula o canal para "Enviar por"', () => {
    const base = { nomeCaixa: 'Canal 2', numero: '+5511900000002', status: 'CONNECTED', ativo: true, pausaMotivo: null };
    expect(senderOptionLabel(base)).toBe('Canal 2 · +5511900000002');
    expect(senderOptionLabel({ ...base, numero: null, status: 'DISCONNECTED' })).toBe('Canal 2 (desconectado)');
  });

  describe('saúde dos números (selo do menu e radar)', () => {
    const ok = {
      status: 'CONNECTED',
      ativo: true,
      pausaMotivo: null,
      limiteDiario: null,
      enviadasHoje: 412,
    };

    it('reconhece o limite do dia só quando há limite', () => {
      expect(senderHitDailyLimit({ limiteDiario: null, enviadasHoje: 9999 })).toBe(false);
      expect(senderHitDailyLimit({ limiteDiario: 0, enviadasHoje: 5 })).toBe(false);
      expect(senderHitDailyLimit({ limiteDiario: 300, enviadasHoje: 299 })).toBe(false);
      expect(senderHitDailyLimit({ limiteDiario: 300, enviadasHoje: 300 })).toBe(true);
    });

    it('descreve cada número com cor, palavra curta e detalhe', () => {
      expect(senderStatusLine(ok)).toEqual({ tom: 'ok', curto: 'Online', detalhe: '412 hoje' });
      expect(senderStatusLine({ ...ok, limiteDiario: 1500, enviadasHoje: 1200 })).toEqual({
        tom: 'ok',
        curto: 'Online',
        detalhe: '1.200/1.500 hoje',
      });
      expect(senderStatusLine({ ...ok, limiteDiario: 300, enviadasHoje: 300 })).toEqual({
        tom: 'atencao',
        curto: 'Limite',
        detalhe: 'Limite do dia · 300/300',
      });
      expect(senderStatusLine({ ...ok, pausaMotivo: '3 falhas' }).curto).toBe('Pausado');
      expect(senderStatusLine({ ...ok, ativo: false }).tom).toBe('neutro');
      expect(senderStatusLine({ ...ok, status: 'DISCONNECTED' }).tom).toBe('erro');
      expect(senderStatusLine({ ...ok, provider: 'mock' }).curto).toBe('Demo');
    });

    it('formata o telefone do número e avisa quando falta', () => {
      expect(senderPhoneLabel('+5511900000001')).toBe('(11) 90000-0001');
      expect(senderPhoneLabel(null)).toBe('Sem número');
      expect(SENDERS_LEVEL_CLASS.parado).toBe('erro');
    });

    it('sem a lista carregada, vale o número principal', () => {
      expect(sendersHealth(null, true)).toMatchObject({ nivel: 'ok', selo: 'Online' });
      expect(sendersHealth(null)).toMatchObject({ nivel: 'sem_numero', selo: 'Conectar' });
    });

    it('nenhum número conectado pede para conectar, mesmo com números cadastrados', () => {
      expect(sendersHealth([])).toMatchObject({ nivel: 'sem_numero', selo: 'Conectar' });
      expect(sendersHealth([{ ...ok, status: 'DISCONNECTED' }, { ...ok, status: 'DISCONNECTED' }])).toMatchObject({
        nivel: 'sem_numero',
        resumo: 'Nenhum canal conectado',
      });
    });

    it('um número só: o selo diz a situação dele', () => {
      expect(sendersHealth([ok])).toEqual({
        nivel: 'ok',
        prontos: 1,
        total: 1,
        selo: 'Online',
        resumo: 'Canal pronto para enviar',
        detalhe: '',
      });
      expect(sendersHealth([{ ...ok, provider: 'mock' }]).selo).toBe('Demo');
      expect(sendersHealth([{ ...ok, pausaMotivo: '3 falhas' }])).toMatchObject({
        nivel: 'parado',
        selo: 'Pausado',
        resumo: 'Nenhum canal enviando agora',
        detalhe: '1 pausado',
      });
    });

    it('vários números: conta os prontos e resume o que está fora', () => {
      expect(sendersHealth([ok, ok, ok])).toMatchObject({
        nivel: 'ok',
        selo: '3/3',
        resumo: '3 canais prontos para enviar',
        detalhe: 'Todos conectados e sem pausa',
      });
      expect(
        sendersHealth([
          ok,
          { ...ok, status: 'DISCONNECTED' },
          { ...ok, status: 'DISCONNECTED' },
          { ...ok, pausaMotivo: 'x' },
          { ...ok, limiteDiario: 10, enviadasHoje: 10 },
        ])
      ).toMatchObject({
        nivel: 'atencao',
        prontos: 1,
        total: 5,
        selo: '1/5',
        resumo: '1 de 5 canais enviando',
        detalhe: '2 desconectados · 1 pausado · 1 no limite do dia',
      });
      expect(sendersHealth([{ ...ok, pausaMotivo: 'x' }, { ...ok, pausaMotivo: 'y' }])).toMatchObject({
        nivel: 'parado',
        selo: '0/2',
        detalhe: '2 pausados',
      });
    });

    it('número desligado pelo operador não conta como problema', () => {
      expect(sendersHealth([ok, ok, { ...ok, ativo: false }])).toMatchObject({ nivel: 'ok', selo: '2/2' });
      expect(sendersHealth([{ ...ok, ativo: false }])).toMatchObject({
        nivel: 'parado',
        total: 0,
        selo: 'Desligado',
      });
    });
  });
});
