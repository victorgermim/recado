import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  campaignIsActive,
  downloadCampaignReport,
  fetchCampaignDetail,
  cancelCampaign,
  deleteCampaign,
  fetchCampaigns,
  setCampaignPaused,
  startCampaignNow,
  syncCampaignStatus,
} from '../lib/campaigns';

function stubFetchJson(body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

describe('web/lib/campaigns', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('monta a URL da lista paginada', async () => {
    const fetchMock = stubFetchJson({ campanhas: [], total: 0 });
    await fetchCampaigns(2, 25);
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3333/api/campaigns?page=2&limit=25');
  });

  it('monta a URL do detalhe só com os filtros preenchidos', async () => {
    const fetchMock = stubFetchJson({});
    await fetchCampaignDetail('c 1', { status: 'todos', q: '  ', page: 1, limit: 100 });
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3333/api/campaigns/c%201?page=1&limit=100');

    await fetchCampaignDetail('c1', { status: 'falhou', q: 'ana' });
    expect(fetchMock.mock.calls[1][0]).toBe('http://localhost:3333/api/campaigns/c1?status=falhou&q=ana');

    await fetchCampaignDetail('c1');
    expect(fetchMock.mock.calls[2][0]).toBe('http://localhost:3333/api/campaigns/c1');
  });

  it('considera ativa a campanha com fila, envio em andamento ou status que ainda pode avançar', () => {
    const now = 1_000_000;
    const base = { total: 1 } as any;
    expect(campaignIsActive({ stats: { ...base, na_fila: 1 } }, now)).toBe(true);
    expect(campaignIsActive({ stats: { ...base, enviando: 1 } }, now)).toBe(true);
    expect(campaignIsActive({ stats: { ...base, entregue: 1 } }, now)).toBe(true);
    expect(campaignIsActive({ stats: { ...base, lido: 1 } }, now)).toBe(false);
    expect(campaignIsActive({ agendadaPara: now + 1, stats: { ...base, na_fila: 1 } }, now)).toBe(false);
    expect(campaignIsActive({ pausada: true, stats: { ...base, na_fila: 1 } }, now)).toBe(false);
  });

  it('cancela e exclui pela rota certa', async () => {
    const fetchMock = stubFetchJson({ cancelados: 2 });
    await cancelCampaign('c 1');
    await deleteCampaign('c 1');
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      ['http://localhost:3333/api/campaigns/c%201/cancel', 'POST'],
      ['http://localhost:3333/api/campaigns/c%201', 'DELETE'],
    ]);
  });

  it('pausa, retoma e adianta (inteiro ou por etapa) pela rota certa', async () => {
    const fetchMock = stubFetchJson({ campanha: {} });
    await setCampaignPaused('c1', true);
    await setCampaignPaused('c1', false);
    await startCampaignNow('c 1');
    await startCampaignNow('c 1', 'boas_vindas');
    await syncCampaignStatus('c 1');
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method, c[1].body])).toEqual([
      ['http://localhost:3333/api/campaigns/c1/pause', 'POST', '{}'],
      ['http://localhost:3333/api/campaigns/c1/resume', 'POST', '{}'],
      ['http://localhost:3333/api/campaigns/c%201/start-now', 'POST', '{}'],
      ['http://localhost:3333/api/campaigns/c%201/start-now', 'POST', JSON.stringify({ tipo: 'boas_vindas' })],
      ['http://localhost:3333/api/campaigns/c%201/sync', 'POST', '{}'],
    ]);
  });

  it('baixa o relatório CSV autenticado via cookie e propaga erro HTTP', async () => {
    vi.useFakeTimers();
    const click = vi.fn();
    const revoke = vi.fn();
    const link: any = { click };
    vi.stubGlobal('window', {});
    vi.stubGlobal('document', { createElement: () => link });
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:1', revokeObjectURL: revoke });
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce({ ok: true, status: 200, blob: async () => new Blob(['a;b']) })
      .mockResolvedValueOnce({ ok: false, status: 500 });
    vi.stubGlobal('fetch', fetchMock);

    await downloadCampaignReport('c1', 'Boas vindas 28/11');
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3333/api/campaigns/c1/report.csv');
    expect(fetchMock.mock.calls[0][1]).toEqual({
      credentials: 'include',
      headers: { 'X-Requested-With': 'recado' },
    });
    expect(link.download).toBe('Boas-vindas-28-11-relatorio.csv');
    expect(click).toHaveBeenCalledTimes(1);
    vi.runAllTimers();
    expect(revoke).toHaveBeenCalledWith('blob:1');

    await expect(downloadCampaignReport('c1', 'x')).rejects.toThrow('HTTP 500');
    vi.useRealTimers();
  });
});
