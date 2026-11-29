import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  createCampoCliente,
  createCliente,
  criarImportacao,
  deleteCampoCliente,
  deleteClienteLgpd,
  enviarMensagemIndividual,
  fetchCamposCliente,
  fetchCliente,
  fetchClientes,
  previewImportacao,
  SITUACAO_LABELS,
  updateCampoCliente,
  updateCliente,
} from '../lib/clients';

function stubFetchJson(body: unknown) {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => body });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const BASE = 'http://localhost:3333/api';

describe('web/lib/clients', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('lista clientes só com os filtros preenchidos', async () => {
    const fetchMock = stubFetchJson({ clientes: [] });
    await fetchClientes();
    await fetchClientes({ q: ' ana ', etiqueta: '', origemCliente: undefined, page: 2, limit: 25 });
    expect(fetchMock.mock.calls.map((c) => c[0])).toEqual([
      `${BASE}/contacts`,
      `${BASE}/contacts?q=ana&page=2&limit=25`,
    ]);
  });

  it('ficha, edição e campos livres usam as rotas e métodos certos', async () => {
    const fetchMock = stubFetchJson({});
    await fetchCliente('55 11');
    await createCliente({ nome: 'Carlos', telefone: '(11) 99999-0000' });
    await updateCliente('5511', { nome: 'Ana', etiquetas: ['VIP'] });
    await deleteClienteLgpd('55 11');
    await fetchCamposCliente();
    await createCampoCliente({ rotulo: 'Quarto', tipo: 'numero' });
    await updateCampoCliente('c 1', { ativo: false });
    await deleteCampoCliente('c 1');
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1]?.method ?? 'GET', c[1]?.body])).toEqual([
      [`${BASE}/contacts/55%2011`, 'GET', undefined],
      [`${BASE}/contacts`, 'POST', JSON.stringify({ nome: 'Carlos', telefone: '(11) 99999-0000' })],
      [`${BASE}/contacts/5511`, 'PATCH', JSON.stringify({ nome: 'Ana', etiquetas: ['VIP'] })],
      [`${BASE}/contacts/55%2011`, 'DELETE', undefined],
      [`${BASE}/contact-fields`, 'GET', undefined],
      [`${BASE}/contact-fields`, 'POST', JSON.stringify({ rotulo: 'Quarto', tipo: 'numero' })],
      [`${BASE}/contact-fields/c%201`, 'PATCH', JSON.stringify({ ativo: false })],
      [`${BASE}/contact-fields/c%201`, 'DELETE', undefined],
    ]);
  });

  it('mensagem individual e adiantar envio', async () => {
    const fetchMock = stubFetchJson({});
    await enviarMensagemIndividual('55 11', { template: 'volte_sempre_pos_atendimento', variaveis: ['Ana', 'Unidade'] });
    const { sendMessageNow } = await import('../lib/campaigns');
    await sendMessageNow('m 1');
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      [`${BASE}/contacts/55%2011/messages`, 'POST'],
      [`${BASE}/messages/m%201/send-now`, 'POST'],
    ]);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ template: 'volte_sempre_pos_atendimento', variaveis: ['Ana', 'Unidade'] });
  });

  it('prévia e gravação da lista', async () => {
    const fetchMock = stubFetchJson({ resumo: {}, atencao: [] });
    const dados = { nome: 'Lista', modo: 'jornada' as const, cadencia: 'segura' as const, linhas: [] };
    await previewImportacao(dados);
    await criarImportacao({ ...dados, duplicatas: 'incluir' });
    expect(fetchMock.mock.calls.map((c) => [c[0], c[1].method])).toEqual([
      [`${BASE}/imports/preview`, 'POST'],
      [`${BASE}/imports`, 'POST'],
    ]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).duplicatas).toBe('incluir');
    expect(SITUACAO_LABELS.duplicata).toContain('Já agendado');
  });
});
