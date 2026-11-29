import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiRequest, clearLegacyStoredToken, revokeSession } from '../lib/api';

function createMockStorage() {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, val: string) => {
      store.set(key, val);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
  };
}

describe('web/lib/api', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('limpa qualquer JWT legado salvo no localStorage (e ignora em SSR sem window)', () => {
    expect(() => clearLegacyStoredToken()).not.toThrow();

    const localStorageMock = createMockStorage();
    localStorageMock.setItem('recado-token', 'jwt-antigo');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', localStorageMock);

    clearLegacyStoredToken();
    expect(localStorageMock.getItem('recado-token')).toBeNull();
  });

  it('envia requisição GET/DELETE com cookie (credentials: include) e X-Requested-With sem Content-Type quando não há body', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiRequest<{ ok: boolean }>('/whatsapp/chatwoot', {
      method: 'DELETE',
      headers: { 'X-Custom': '1' },
    });
    expect(data).toEqual({ ok: true });
    const [, init] = fetchMock.mock.calls[0];
    expect((init as RequestInit).credentials).toBe('include');
    expect((init as RequestInit).headers).not.toHaveProperty('Content-Type');
    expect((init as RequestInit).headers).toMatchObject({
      'X-Requested-With': 'recado',
      'X-Custom': '1',
    });
  });

  it('envia Content-Type application/json quando há body e retorna resposta em 2xx mesmo sem JSON ou com body null', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ status: 'ok' }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      )
      .mockResolvedValueOnce(new Response(null, { status: 204 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ ok: true }), { status: 200 }));
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiRequest<{ status: string }>('/health', {
      method: 'POST',
      body: JSON.stringify({ ping: true }),
    });
    expect(data).toEqual({ status: 'ok' });
    expect(fetchMock).toHaveBeenCalledWith(
      'http://localhost:3333/api/health',
      expect.objectContaining({
        credentials: 'include',
        headers: expect.objectContaining({
          'X-Requested-With': 'recado',
          'Content-Type': 'application/json',
        }),
      })
    );

    const emptyData = await apiRequest('/empty');
    expect(emptyData).toEqual({});

    const nullBodyData = await apiRequest('/null-body', { method: 'POST', body: null });
    expect(nullBodyData).toEqual({ ok: true });
  });

  it('lança erro com status e mensagem (error, message ou fallback HTTP) em respostas 4xx/5xx', async () => {
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ error: 'Credenciais inválidas.' }), {
            status: 401,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(
          new Response(JSON.stringify({ message: 'Limite excedido.' }), {
            status: 429,
            headers: { 'Content-Type': 'application/json' },
          })
        )
        .mockResolvedValueOnce(new Response('<html>Bad Gateway</html>', { status: 502 }))
    );

    await expect(apiRequest('/auth/login', { method: 'POST', body: '{}' })).rejects.toMatchObject({
      message: 'Credenciais inválidas.',
      status: 401,
    });

    await expect(apiRequest('/rate-limit')).rejects.toMatchObject({
      message: 'Limite excedido.',
      status: 429,
    });

    await expect(apiRequest('/gateway')).rejects.toMatchObject({
      message: 'Erro HTTP 502',
      status: 502,
    });
  });

  it('logout revoga a sessão no servidor via cookie e ignora falha de rede', async () => {
    const localStorageMock = createMockStorage();
    localStorageMock.setItem('recado-token', 'legado');
    vi.stubGlobal('window', {});
    vi.stubGlobal('localStorage', localStorageMock);
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ok: true }) });
    vi.stubGlobal('fetch', fetchMock);

    await revokeSession();
    expect(localStorageMock.getItem('recado-token')).toBeNull();
    expect(fetchMock.mock.calls[0][0]).toBe('http://localhost:3333/api/auth/logout');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      method: 'POST',
      credentials: 'include',
      headers: expect.objectContaining({ 'X-Requested-With': 'recado' }),
    });

    fetchMock.mockRejectedValueOnce(new Error('sem rede'));
    await expect(revokeSession()).resolves.toBeUndefined();
  });
});
