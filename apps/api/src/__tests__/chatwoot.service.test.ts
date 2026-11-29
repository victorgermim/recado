import dns from 'node:dns';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { env } from '../config/env.js';
import {
  assertChatwootDestination,
  assertSafeExternalUrl,
  ChatwootError,
  ensureChatwootWebhook,
  getChatwootConversationMessages,
  getChatwootInboxDetails,
  isTrustedChatwootOrigin,
  listChatwootInboxes,
  resolveChatwootHttpError,
  sendMessageViaChatwoot,
} from '../services/chatwoot.service.js';

const baseConfig = {
  url: 'https://chatwoot.exemplo.com///',
  accountId: '1',
  inboxId: '6',
  token: 'admin_secret_token',
};

function mockJsonResponse(body: unknown, status = 200) {
  return new Response(body === null ? '' : JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('chatwoot.service', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('lista inboxes normalizando payload e enviando api_access_token', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      mockJsonResponse({
        payload: [
          {
            id: 6,
            name: 'Recepção · Pousada Exemplo',
            phone_number: '+5511900000001',
            provider: 'whatsapp_cloud',
            channel_type: 'Channel::Whatsapp',
          },
        ],
      })
    );
    vi.stubGlobal('fetch', fetchMock);

    const inboxes = await listChatwootInboxes(baseConfig.url, baseConfig.accountId, baseConfig.token);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe('https://chatwoot.exemplo.com/api/v1/accounts/1/inboxes');
    expect((init as RequestInit).headers).toMatchObject({
      api_access_token: 'admin_secret_token',
    });
    expect(inboxes).toEqual([
      {
        id: 6,
        nomeCaixa: 'Recepção · Pousada Exemplo',
        numero: '+5511900000001',
        provider: 'whatsapp_cloud',
        channelType: 'Channel::Whatsapp',
        reautorizar: false,
      },
    ]);
  });

  it('lê reauthorization_required em getChatwootInboxDetails', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(mockJsonResponse({ id: 6, name: 'Caixa API', reauthorization_required: true }))
    );
    const details = await getChatwootInboxDetails(baseConfig);
    expect(details).toMatchObject({ nomeCaixa: 'Caixa API', numero: '', channelType: 'Channel::Api', reautorizar: true });
  });

  it('executa fluxo de 5 etapas quando contato e conversa ainda não existem', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ payload: [] }))
      .mockResolvedValueOnce(mockJsonResponse({ payload: { contact: { id: 42 } } }))
      .mockResolvedValueOnce(mockJsonResponse({ payload: [] }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 99 }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 777 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendMessageViaChatwoot(
      baseConfig,
      'Mariana Costa',
      '5511900002100',
      'Olá Mariana!'
    );

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(result).toEqual({
      contactId: 42,
      conversaId: 99,
      mensagemId: 'cw-99-777',
    });
  });

  it('reutiliza contato e conversa aberta existente na mesma caixa', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 15 }] }))
      .mockResolvedValueOnce(
        mockJsonResponse({
          payload: [
            { id: 101, inbox_id: 2, status: 'open' },
            { id: 202, inbox_id: 6, status: 'open' },
          ],
        })
      )
      .mockResolvedValueOnce(mockJsonResponse({ id: 888 }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await sendMessageViaChatwoot(
      baseConfig,
      'Rafael Lima',
      '+5511999112233',
      'Transfer confirmado'
    );

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result).toEqual({
      contactId: 15,
      conversaId: 202,
      mensagemId: 'cw-202-888',
    });
  });

  it('lança ChatwootError com código correto para config ausente, HTTP error e falha de rede', async () => {
    await expect(
      getChatwootInboxDetails({ ...baseConfig, token: '' })
    ).rejects.toMatchObject({ name: 'ChatwootError', codigo: 400 });

    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(mockJsonResponse({ error: 'Unauthorized' }, 401))
    );
    await expect(getChatwootInboxDetails(baseConfig)).rejects.toMatchObject({
      name: 'ChatwootError',
      codigo: 401,
      message: 'Unauthorized',
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('ECONNREFUSED')));
    await expect(getChatwootInboxDetails(baseConfig)).rejects.toBeInstanceOf(ChatwootError);
    await expect(getChatwootInboxDetails(baseConfig)).rejects.toMatchObject({ codigo: 502 });

    // Resposta HTTP de erro não-JSON
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('Bad Gateway HTML', { status: 503 })));
    await expect(getChatwootInboxDetails(baseConfig)).rejects.toMatchObject({
      codigo: 503,
      message: 'Chatwoot respondeu HTTP 503',
    });
  });

  it('listChatwootInboxes aceita array direto', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(mockJsonResponse([{ id: 7 }])));
    const directList = await listChatwootInboxes(baseConfig.url, baseConfig.accountId, baseConfig.token);
    expect(directList).toHaveLength(1);
    expect(directList[0].nomeCaixa).toBe('Caixa #7');
  });

  it('trata conversa resolved, falha 422 ao criar contato e falha 422 ao criar conversa', async () => {
    // 1. Contato existe, conversa existente está resolved -> cria nova conversa
    const fetchResolved = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 20 }] }))
      .mockResolvedValueOnce(
        mockJsonResponse({
          payload: [{ id: 300, inbox_id: 6, status: 'resolved' }],
        })
      )
      .mockResolvedValueOnce(mockJsonResponse({ id: 301 }))
      .mockResolvedValueOnce(mockJsonResponse({}));
    vi.stubGlobal('fetch', fetchResolved);

    const sent = await sendMessageViaChatwoot(baseConfig, '', '5511999111111', 'Oi');
    expect(sent.conversaId).toBe(301);
    expect(sent.mensagemId).toMatch(/^cw-301-\d+$/);

    // 2. Falha 422 quando contato não retorna id
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(mockJsonResponse({ payload: [] }))
        .mockResolvedValueOnce(mockJsonResponse({}))
    );
    await expect(
      sendMessageViaChatwoot(baseConfig, '', '5511999111111', 'Oi')
    ).rejects.toMatchObject({ codigo: 422 });

    // 3. Falha 422 quando conversa não retorna id
    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 20 }] }))
        .mockResolvedValueOnce(mockJsonResponse({ payload: [] }))
        .mockResolvedValueOnce(mockJsonResponse({}))
    );
    await expect(
      sendMessageViaChatwoot(baseConfig, 'Teste', '5511999111111', 'Oi')
    ).rejects.toMatchObject({ codigo: 422 });
  });

  it('com contato em cache pula busca/criação e cai para a busca se o contato sumiu (404)', async () => {
    const fetchMock = vi
      .fn()
      // 1ª chamada: contato em cache -> conversas
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 77, inbox_id: 6, status: 'open' }] }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 501 }));
    vi.stubGlobal('fetch', fetchMock);

    const res = await sendMessageViaChatwoot(baseConfig, 'Mariana', '5511900002100', 'Oi', {
      contactId: 10,
    });
    expect(res).toEqual({ contactId: 10, conversaId: 77, mensagemId: 'cw-77-501' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][0]).toContain('/contacts/10/conversations');

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ error: 'not found' }, 404)) // contato em cache sumiu
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 11 }] })) // busca
      .mockResolvedValueOnce(mockJsonResponse({ payload: [] })) // conversas
      .mockResolvedValueOnce(mockJsonResponse({ id: 88 })) // cria conversa
      .mockResolvedValueOnce(mockJsonResponse({ id: 9 })); // envia
    const res2 = await sendMessageViaChatwoot(baseConfig, 'Mariana', '5511900002100', 'Oi', {
      contactId: 10,
    });
    expect(res2).toEqual({ contactId: 11, conversaId: 88, mensagemId: 'cw-88-9' });

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(mockJsonResponse({ error: 'boom' }, 500));
    await expect(
      sendMessageViaChatwoot(baseConfig, 'Mariana', '5511900002100', 'Oi', { contactId: 10 })
    ).rejects.toMatchObject({ codigo: 500 });
  });

  it('queda de rede no passo final vira erro ambíguo; erro HTTP no passo final não', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 77, inbox_id: 6, status: 'open' }] }))
      .mockRejectedValueOnce(new TypeError('socket hang up'));
    vi.stubGlobal('fetch', fetchMock);
    const err = await sendMessageViaChatwoot(baseConfig, 'M', '5511900002100', 'Oi', { contactId: 10 }).catch(
      (e) => e
    );
    expect(err).toBeInstanceOf(ChatwootError);
    expect(err).toMatchObject({ rede: true, ambiguo: true, codigo: 502 });

    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 77, inbox_id: 6, status: 'open' }] }))
      .mockResolvedValueOnce(mockJsonResponse({ error: 'unprocessable' }, 422));
    const err2 = await sendMessageViaChatwoot(baseConfig, 'M', '5511900002100', 'Oi', { contactId: 10 }).catch(
      (e) => e
    );
    expect(err2).toMatchObject({ ambiguo: false, codigo: 422 });
  });

  it('cobre fallbacks de normalizeInbox, listChatwootInboxes vazio, erro de rede sem mensagem e resolveChatwootHttpError', async () => {
    expect(resolveChatwootHttpError(new ChatwootError('Proibido', 403), 'padrao')).toEqual({
      status: 403,
      error: 'Proibido',
    });
    expect(resolveChatwootHttpError({}, 'Erro padrão')).toEqual({
      status: 502,
      error: 'Erro padrão',
    });

    vi.stubGlobal('fetch', vi.fn().mockRejectedValueOnce({}));
    await expect(getChatwootInboxDetails(baseConfig)).rejects.toMatchObject({
      codigo: 502,
      message: expect.stringContaining('erro de rede'),
    });

    vi.stubGlobal(
      'fetch',
      vi
        .fn()
        .mockResolvedValueOnce(mockJsonResponse({})) // getChatwootInboxDetails sem id/name
        .mockResolvedValueOnce(mockJsonResponse({})) // listChatwootInboxes nem payload nem array
        .mockResolvedValueOnce(mockJsonResponse([{}])) // normalizeInbox totalmente vazio sem fallbackId
        .mockResolvedValueOnce(mockJsonResponse({})) // sendMessageViaChatwoot listConversations sem payload
        .mockResolvedValueOnce(mockJsonResponse({ id: 90 })) // cria conversa
        .mockResolvedValueOnce(mockJsonResponse({ id: 1 })) // envia mensagem
    );

    const details = await getChatwootInboxDetails({ ...baseConfig, inboxId: '0' });
    expect(details.nomeCaixa).toBe('Caixa #0');

    expect(await listChatwootInboxes(baseConfig.url, baseConfig.accountId, baseConfig.token)).toEqual([]);

    const emptyItem = await listChatwootInboxes(baseConfig.url, baseConfig.accountId, baseConfig.token);
    expect(emptyItem[0]).toMatchObject({ id: 0, nomeCaixa: 'Caixa #' });

    const sent = await sendMessageViaChatwoot(baseConfig, 'Ana', '5511900002100', 'Oi', { contactId: 5 });
    expect(sent.conversaId).toBe(90);
  });

  it('vincula contact_inboxes quando contato em cache troca de caixa (404/422) e propaga erro 500 ao criar conversa', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(mockJsonResponse({ payload: [{ id: 10, inbox_id: 2, status: 'open' }] })) // só tem conversa na caixa 2
      .mockResolvedValueOnce(mockJsonResponse({ error: 'ContactInbox not found' }, 422)) // POST /conversations na caixa 6 falha
      .mockResolvedValueOnce(mockJsonResponse({ source_id: '5511900002100' })) // POST /contacts/50/contact_inboxes
      .mockResolvedValueOnce(mockJsonResponse({ id: 404 })) // POST /conversations tentativa 2
      .mockResolvedValueOnce(mockJsonResponse({ id: 901 })); // POST /messages
    vi.stubGlobal('fetch', fetchMock);

    const ok = await sendMessageViaChatwoot(baseConfig, 'Ana', '5511900002100', 'Oi pelo canal 2', {
      contactId: 50,
    });
    expect(ok).toEqual({ contactId: 50, conversaId: 404, mensagemId: 'cw-404-901' });
    expect(fetchMock.mock.calls[2][0]).toBe(
      'https://chatwoot.exemplo.com/api/v1/accounts/1/contacts/50/contact_inboxes'
    );
    expect(JSON.parse(fetchMock.mock.calls[2][1].body)).toEqual({ inbox_id: 6 });

    // Erro 500 ao abrir conversa não tenta contact_inboxes e propaga direto
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({ payload: [] }))
      .mockResolvedValueOnce(mockJsonResponse({ error: 'internal' }, 500));
    await expect(
      sendMessageViaChatwoot(baseConfig, 'Ana', '5511900002100', 'Oi', { contactId: 50 })
    ).rejects.toMatchObject({ codigo: 500 });
  });

  it('lista mensagens da conversa normalizando tipos, status, conteúdo e erro externo', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        mockJsonResponse({
          payload: [
            {
              id: 101,
              status: 'READ',
              message_type: 1,
              content: '  Olá, bem-vindo!  ',
              created_at: 1700000100,
              content_attributes: {},
            },
            {
              id: 102,
              status: '',
              message_type: 0,
              content: ' Recebido! ',
              created_at: 1700000200,
            },
            {
              id: 103,
              status: 'FAILED',
              message_type: 'outgoing',
              content: 'Tentativa',
              created_at: 1700000300,
              content_attributes: { external_error: ' 131026: Undeliverable ' },
            },
            {
              message_type: 'incoming',
              content: null,
              content_attributes: { external_error: '   ' },
            },
            {
              id: 105,
              message_type: 2,
            },
          ],
        })
      )
      .mockResolvedValueOnce(mockJsonResponse({}));
    vi.stubGlobal('fetch', fetchMock);

    const msgs = await getChatwootConversationMessages(
      { url: baseConfig.url, accountId: '1', token: baseConfig.token },
      555
    );
    expect(fetchMock.mock.calls[0][0]).toBe(
      'https://chatwoot.exemplo.com/api/v1/accounts/1/conversations/555/messages'
    );
    expect(msgs).toEqual([
      {
        id: 101,
        status: 'read',
        messageType: 'outgoing',
        content: 'Olá, bem-vindo!',
        createdAt: 1700000100,
        externalError: undefined,
      },
      {
        id: 102,
        status: undefined,
        messageType: 'incoming',
        content: 'Recebido!',
        createdAt: 1700000200,
        externalError: undefined,
      },
      {
        id: 103,
        status: 'failed',
        messageType: 'outgoing',
        content: 'Tentativa',
        createdAt: 1700000300,
        externalError: '131026: Undeliverable',
      },
      {
        id: 0,
        status: undefined,
        messageType: 'incoming',
        content: '',
        createdAt: 0,
        externalError: undefined,
      },
      {
        id: 105,
        status: undefined,
        messageType: 'other',
        content: '',
        createdAt: 0,
        externalError: undefined,
      },
    ]);

    const empty = await getChatwootConversationMessages(
      { url: baseConfig.url, accountId: '1', token: baseConfig.token },
      556
    );
    expect(empty).toEqual([]);
  });

  it('cadastra ou atualiza o webhook na conta do Chatwoot sem duplicar', async () => {
    const base = { url: baseConfig.url, accountId: '1', token: baseConfig.token };
    const targetUrl = '  https://api.exemplo.com/api/webhooks/chatwoot  ';

    // 1. Já existe com todas as assinaturas em payload.webhooks -> não faz PATCH nem POST
    const fetchMock = vi.fn().mockResolvedValueOnce(
      mockJsonResponse({
        payload: {
          webhooks: [
            {},
            {
              id: 12,
              url: 'https://api.exemplo.com/api/webhooks/chatwoot',
              subscriptions: ['message_created', 'message_updated'],
            },
          ],
        },
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    expect(await ensureChatwootWebhook(base, targetUrl)).toEqual({ id: 12, criado: false });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 2. Existe em array direto, mas falta assinatura (e subscriptions não-array / sem id) -> PATCH
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            id: 15,
            url: 'https://api.exemplo.com/api/webhooks/chatwoot',
            subscriptions: ['conversation_created', 'message_created'],
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse({ id: 15 }))
      .mockResolvedValueOnce(
        mockJsonResponse([
          {
            url: 'https://api.exemplo.com/api/webhooks/chatwoot',
            subscriptions: null,
          },
        ])
      )
      .mockResolvedValueOnce(mockJsonResponse({}));

    expect(await ensureChatwootWebhook(base, targetUrl)).toEqual({ id: 15, criado: false });
    expect(fetchMock.mock.calls[1][0]).toBe('https://chatwoot.exemplo.com/api/v1/accounts/1/webhooks/15');
    expect(fetchMock.mock.calls[1][1].method).toBe('PATCH');
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({
      webhook: { subscriptions: ['conversation_created', 'message_created', 'message_updated'] },
    });

    expect(await ensureChatwootWebhook(base, targetUrl)).toEqual({ id: 0, criado: false });

    // 3. Não existe -> cria via POST (formatos payload.webhook.id, id direto e vazio)
    fetchMock.mockReset();
    fetchMock
      .mockResolvedValueOnce(mockJsonResponse({}))
      .mockResolvedValueOnce(mockJsonResponse({ payload: { webhook: { id: 21 } } }))
      .mockResolvedValueOnce(mockJsonResponse({ payload: { webhooks: [] } }))
      .mockResolvedValueOnce(mockJsonResponse({ id: 22 }))
      .mockResolvedValueOnce(mockJsonResponse({ payload: { webhooks: [] } }))
      .mockResolvedValueOnce(mockJsonResponse({}));

    expect(await ensureChatwootWebhook(base, targetUrl)).toEqual({ id: 21, criado: true });
    expect(fetchMock.mock.calls[1][0]).toBe('https://chatwoot.exemplo.com/api/v1/accounts/1/webhooks');
    expect(fetchMock.mock.calls[1][1].method).toBe('POST');
    expect(await ensureChatwootWebhook(base, targetUrl)).toEqual({ id: 22, criado: true });
    expect(await ensureChatwootWebhook(base, targetUrl)).toEqual({ id: 0, criado: true });
  });

  it('bloqueia SSRF (IPs privados, loopback, link-local, credenciais, HTTP em prod)', () => {
    const blockedUrls: Array<[string, { requireHttps?: boolean }?]> = [
      ['nao-e-url'],
      ['ftp://chatwoot.exemplo.com'],
      ['http://chatwoot.exemplo.com', { requireHttps: true }],
      ['https://admin:123@chatwoot.exemplo.com'],
      ['http://localhost:3000'],
      ['http://painel.localhost'],
      ['http://servidor.local'],
      ['http://banco.internal'],
      ['https://postgres:5432', { requireHttps: true }],
      ['http://[::1]:3000'],
      ['http://[::]:3000'],
      ['http://[fe80::1]:3000'],
      ['http://[fc00::1]:3000'],
      ['http://[fd12::1]:3000'],
      ['http://[::ffff:127.0.0.1]:3000'],
      ['http://0.0.0.0'],
      ['http://10.0.0.5'],
      ['http://127.0.0.1:8080'],
      ['http://169.254.169.254/latest/meta-data'],
      ['http://172.20.0.2'],
      ['http://192.168.1.10'],
      ['http://100.64.0.1'],
    ];
    for (const [u, opts] of blockedUrls) {
      expect(() => assertSafeExternalUrl(u, opts), u).toThrow(ChatwootError);
    }

    expect(assertSafeExternalUrl('http://chatwoot:3000', { requireHttps: false }).hostname).toBe('chatwoot');
    expect(assertSafeExternalUrl('https://8.8.8.8', { requireHttps: true }).hostname).toBe('8.8.8.8');
    expect(assertSafeExternalUrl('https://[2606:4700:4700::1111]', { requireHttps: true }).hostname).toBe(
      '[2606:4700:4700::1111]'
    );
  });

  it('origens do .env (CHATWOOT_URL / CHATWOOT_ALLOWED_ORIGINS) passam direto, mesmo internas', async () => {
    const prevUrl = env.chatwootUrl;
    const prevAllowed = env.chatwootAllowedOrigins;
    const lookup = vi.spyOn(dns.promises, 'lookup');
    try {
      env.chatwootUrl = 'http://chatwoot:3000';
      env.chatwootAllowedOrigins = ['https://chat2.exemplo.com'];
      expect(isTrustedChatwootOrigin('http://chatwoot:3000')).toBe(true);
      expect(isTrustedChatwootOrigin('https://chat2.exemplo.com')).toBe(true);
      expect(isTrustedChatwootOrigin('https://outro.exemplo')).toBe(false);
      // Interno e sem HTTPS, mas é a configuração do servidor: aceito (o worker usa esse endereço).
      expect(assertSafeExternalUrl('http://chatwoot:3000/app', { requireHttps: true }).hostname).toBe('chatwoot');
      expect((await assertChatwootDestination('https://chat2.exemplo.com/x')).hostname).toBe(
        'chat2.exemplo.com'
      );
      expect(lookup).not.toHaveBeenCalled();
    } finally {
      env.chatwootUrl = prevUrl;
      env.chatwootAllowedOrigins = prevAllowed;
    }
  });

  it('assertChatwootDestination: produção só aceita origem configurada; fora dela confere o DNS', async () => {
    const lookup = vi.spyOn(dns.promises, 'lookup');

      env.isProduction = true;
    const prevUrl = env.chatwootUrl;
    env.chatwootUrl = 'https://chatwoot.exemplo.com';
    try {
      await expect(assertChatwootDestination('https://chatwoot.atacante.exemplo')).rejects.toThrow(
        'CHATWOOT_ALLOWED_ORIGINS'
      );
      expect((await assertChatwootDestination(env.chatwootUrl)).origin).toBe(new URL(env.chatwootUrl).origin);
    } finally {
      env.isProduction = false;
      env.chatwootUrl = prevUrl;
    }

    // IP literal público: não precisa de DNS
    expect((await assertChatwootDestination('https://8.8.8.8')).hostname).toBe('8.8.8.8');
    expect((await assertChatwootDestination('https://[2606:4700:4700::1111]')).hostname).toBe(
      '[2606:4700:4700::1111]'
    );
    expect(lookup).not.toHaveBeenCalled();

    lookup.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '2606:2800:220:1::1', family: 6 },
    ] as any);
    expect((await assertChatwootDestination('https://chat.exemplo.com')).hostname).toBe('chat.exemplo.com');
    expect(lookup).toHaveBeenCalledWith('chat.exemplo.com', { all: true, verbatim: true });

    // Basta um dos IPs ser interno (DNS apontando para a rede da VPS)
    lookup.mockResolvedValueOnce([
      { address: '93.184.216.34', family: 4 },
      { address: '172.17.0.1', family: 4 },
    ] as any);
    await expect(assertChatwootDestination('https://chat.exemplo.com')).rejects.toThrow('rede interna');

    lookup.mockRejectedValueOnce(new Error('ENOTFOUND'));
    await expect(assertChatwootDestination('https://nao-existe.exemplo')).rejects.toThrow('DNS');

    // As checagens síncronas continuam valendo antes do DNS
    await expect(assertChatwootDestination('http://169.254.169.254')).rejects.toThrow(ChatwootError);
  });

  it('mensagem de erro do servidor remoto volta limitada a 300 caracteres', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(mockJsonResponse({ message: 'x'.repeat(5000) }, 422)));
    const err = await listChatwootInboxes(baseConfig.url, '1', 'tok').catch((e) => e);
    expect(err).toBeInstanceOf(ChatwootError);
    expect(err.message).toHaveLength(300);
    expect(err.codigo).toBe(422);
  });
});
