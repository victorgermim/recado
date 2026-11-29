import dns from 'node:dns';
import { isIP } from 'node:net';
import { ChannelConversationMessage, ChannelError } from '../channels/message-channel.js';
import { env, parseOriginList } from '../config/env.js';

export interface ChatwootConfig {
  url: string;
  accountId: string;
  inboxId: string;
  token: string;
}

export interface ChatwootInboxDetails {
  id: number;
  nomeCaixa: string;
  numero: string;
  provider: string;
  channelType: string;
  /** O Chatwoot pede nova autorização da caixa (ex.: token da Meta vencido): não dá para enviar. */
  reautorizar: boolean;
}

/** Erro de uma chamada ao Chatwoot. É um `ChannelError`: o worker classifica do mesmo jeito. */
export class ChatwootError extends ChannelError {
  constructor(message: string, codigo = 500, opts?: { rede?: boolean; ambiguo?: boolean }) {
    super(message, codigo, opts);
    this.name = 'ChatwootError';
  }
}

export function resolveChatwootHttpError(
  err: unknown,
  fallbackMessage: string
): { status: number; error: string } {
  const anyErr = err as { codigo?: unknown; message?: unknown } | null | undefined;
  const status = typeof anyErr?.codigo === 'number' && anyErr.codigo >= 400 ? anyErr.codigo : 502;
  const error =
    typeof anyErr?.message === 'string' && anyErr.message ? anyErr.message : fallbackMessage;
  return { status, error };
}

function isPrivateOrReservedHost(hostname: string, isProduction: boolean): boolean {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host.endsWith('.localhost') ||
    host.endsWith('.local') ||
    host.endsWith('.internal')
  ) {
    return true;
  }
  if (isProduction && !host.includes('.') && !host.includes(':')) {
    return true;
  }
  // IPv6 loopback, não especificado, link-local ou ULA (fc00::/7) e IPv4-mapped
  if (host.includes(':')) {
    if (
      host === '::1' ||
      host === '::' ||
      host.startsWith('fe80:') ||
      host.startsWith('fc') ||
      host.startsWith('fd') ||
      host.startsWith('::ffff:')
    ) {
      return true;
    }
  }
  const ipv4 = host.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [, a, b] = ipv4.map(Number);
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127)
    ) {
      return true;
    }
  }
  return false;
}

/**
 * Origens de Chatwoot definidas por quem opera o servidor (CHATWOOT_URL e CHATWOOT_ALLOWED_ORIGINS).
 * Podem ser endereços internos (ex.: http://chatwoot:3000 na rede do Docker): são configuração, não
 * entrada de usuário.
 */
export function isTrustedChatwootOrigin(origin: string): boolean {
  return parseOriginList(env.chatwootUrl).includes(origin) || env.chatwootAllowedOrigins.includes(origin);
}

/**
 * Valida URLs externas (Chatwoot) contra SSRF: recusa IPs privados/loopback/metadata,
 * credenciais embutidas na URL e exige HTTPS em produção. As origens configuradas no .env
 * (isTrustedChatwootOrigin) passam direto.
 */
export function assertSafeExternalUrl(rawUrl: string, opts?: { requireHttps?: boolean }): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new ChatwootError('Informe uma URL válida para o servidor.', 400);
  }
  if (isTrustedChatwootOrigin(parsed.origin)) return parsed;
  const requireHttps = opts?.requireHttps ?? env.isProduction;
  if (parsed.protocol !== 'https:' && (requireHttps || parsed.protocol !== 'http:')) {
    throw new ChatwootError(
      requireHttps ? 'Em produção, o endereço precisa usar HTTPS.' : 'Protocolo de URL inválido.',
      400
    );
  }
  if (parsed.username || parsed.password) {
    throw new ChatwootError('A URL não pode conter usuário ou senha embutidos.', 400);
  }
  if (isPrivateOrReservedHost(parsed.hostname, requireHttps)) {
    throw new ChatwootError('Endereço interno ou privado não permitido.', 400);
  }
  return parsed;
}

/**
 * Validação completa de um servidor Chatwoot digitado pelo admin, antes de mandar qualquer
 * requisição para ele:
 * - origem do .env (CHATWOOT_URL / CHATWOOT_ALLOWED_ORIGINS): aceita;
 * - em produção, qualquer outra origem é recusada;
 * - fora de produção, o nome precisa resolver só para IPs públicos (um domínio apontando para
 *   127.0.0.1 ou para a rede interna não passa).
 */
export async function assertChatwootDestination(rawUrl: string): Promise<URL> {
  const parsed = assertSafeExternalUrl(rawUrl);
  if (isTrustedChatwootOrigin(parsed.origin)) return parsed;
  if (env.isProduction) {
    throw new ChatwootError(
      'Servidor Chatwoot não autorizado. Use o endereço do CHATWOOT_URL ou peça para incluí-lo em CHATWOOT_ALLOWED_ORIGINS.',
      400
    );
  }
  const host = parsed.hostname.replace(/^\[|\]$/g, '');
  if (isIP(host)) return parsed;
  let addresses: Array<{ address: string }>;
  try {
    addresses = await dns.promises.lookup(host, { all: true, verbatim: true });
  } catch {
    throw new ChatwootError('Não foi possível encontrar o servidor informado (DNS).', 400);
  }
  if (addresses.some((a) => isPrivateOrReservedHost(a.address, true))) {
    throw new ChatwootError('O endereço informado aponta para uma rede interna ou privada.', 400);
  }
  return parsed;
}

function baseUrl(url: string, accountId: string): string {
  const parsed = assertSafeExternalUrl(url);
  const cleanUrl = `${parsed.origin}${parsed.pathname}`.replace(/\/+$/, '');
  const cleanAccount = encodeURIComponent(accountId.trim() || '1');
  return `${cleanUrl}/api/v1/accounts/${cleanAccount}`;
}

async function chatwootRequest<T = any>(
  url: string,
  accountId: string,
  token: string,
  path: string,
  init?: RequestInit
): Promise<T> {
  if (!url?.trim() || !token?.trim()) {
    throw new ChatwootError(
      'URL ou Token do Chatwoot não configurado. Preencha no .env ou nas configurações avançadas.',
      400
    );
  }

  const endpoint = `${baseUrl(url, accountId)}${path}`;
  let response: Response;

  try {
    response = await fetch(endpoint, {
      signal: AbortSignal.timeout(env.chatwootTimeoutMs),
      redirect: 'error',
      ...init,
      headers: {
        api_access_token: token.trim(),
        'Content-Type': 'application/json',
        Accept: 'application/json',
        ...(init?.headers ?? {}),
      },
    });
  } catch (err: any) {
    throw new ChatwootError(
      `Não foi possível conectar ao servidor Chatwoot (${err?.message || 'erro de rede'})`,
      502,
      { rede: true }
    );
  }

  const text = await response.text();
  let data: any = {};
  if (text) {
    try {
      data = JSON.parse(text);
    } catch {
      data = {};
    }
  }

  if (!response.ok) {
    // Texto do servidor remoto é limitado: nunca devolve uma página inteira ao painel.
    throw new ChatwootError(
      String(data?.message || data?.error || `Chatwoot respondeu HTTP ${response.status}`).slice(0, 300),
      response.status
    );
  }

  return data as T;
}

function normalizeInbox(raw: any, fallbackInboxId?: string): ChatwootInboxDetails {
  return {
    id: Number(raw?.id ?? fallbackInboxId ?? 0),
    nomeCaixa: raw?.name || `Caixa #${fallbackInboxId ?? raw?.id ?? ''}`,
    numero: raw?.phone_number || '',
    provider: raw?.provider || 'default',
    channelType: raw?.channel_type || 'Channel::Api',
    reautorizar: raw?.reauthorization_required === true,
  };
}

export async function getChatwootInboxDetails(
  config: ChatwootConfig
): Promise<ChatwootInboxDetails> {
  const inbox = await chatwootRequest<any>(
    config.url,
    config.accountId,
    config.token,
    `/inboxes/${config.inboxId.trim()}`
  );
  return normalizeInbox(inbox, config.inboxId);
}

export async function listChatwootInboxes(
  url: string,
  accountId: string,
  token: string
): Promise<ChatwootInboxDetails[]> {
  const res = await chatwootRequest<{ payload?: any[] }>(
    url,
    accountId,
    token,
    '/inboxes'
  );
  const items = Array.isArray(res?.payload) ? res.payload : Array.isArray(res) ? res : [];
  return items.map((item) => normalizeInbox(item));
}

export type ChatwootConversationMessage = ChannelConversationMessage;

/**
 * Busca as mensagens de uma conversa no Chatwoot (onde `message.status` vem preenchido com
 * `sent`, `delivered`, `read` ou `failed`, além de eventuais respostas do cliente).
 */
export async function getChatwootConversationMessages(
  base: Omit<ChatwootConfig, 'inboxId'>,
  conversaId: number
): Promise<ChatwootConversationMessage[]> {
  const res = await chatwootRequest<{ payload?: any[] }>(
    base.url,
    base.accountId,
    base.token,
    `/conversations/${conversaId}/messages`
  );
  const items = Array.isArray(res?.payload) ? res.payload : [];
  return items.map((m) => {
    const mt = m?.message_type;
    const messageType =
      mt === 0 || mt === 'incoming'
        ? 'incoming'
        : mt === 1 || mt === 'outgoing'
        ? 'outgoing'
        : 'other';
    const rawErr = m?.content_attributes?.external_error;
    return {
      id: Number(m?.id ?? 0),
      status: typeof m?.status === 'string' && m.status ? m.status.toLowerCase() : undefined,
      messageType,
      content: typeof m?.content === 'string' ? m.content.trim() : '',
      createdAt: Number(m?.created_at ?? 0),
      externalError: typeof rawErr === 'string' && rawErr.trim() ? rawErr.trim() : undefined,
    };
  });
}

/**
 * Garante que o webhook do sistema (`message_created` + `message_updated`) está cadastrado
 * na conta do Chatwoot, criando ou atualizando as assinaturas se necessário.
 */
export async function ensureChatwootWebhook(
  base: Omit<ChatwootConfig, 'inboxId'>,
  webhookUrl: string
): Promise<{ id: number; criado: boolean }> {
  const cleanTarget = webhookUrl.trim();
  const required = ['message_created', 'message_updated'];
  const existingRes = await chatwootRequest<any>(base.url, base.accountId, base.token, '/webhooks');
  const list: any[] = Array.isArray(existingRes?.payload?.webhooks)
    ? existingRes.payload.webhooks
    : Array.isArray(existingRes)
    ? existingRes
    : [];

  const found = list.find((w) => String(w?.url ?? '').trim() === cleanTarget);
  if (found) {
    const subs: string[] = Array.isArray(found.subscriptions) ? found.subscriptions : [];
    const missing = required.filter((ev) => !subs.includes(ev));
    if (missing.length > 0) {
      await chatwootRequest(base.url, base.accountId, base.token, `/webhooks/${found.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ webhook: { subscriptions: [...new Set([...subs, ...required])] } }),
      });
    }
    return { id: Number(found.id ?? 0), criado: false };
  }

  const created = await chatwootRequest<any>(base.url, base.accountId, base.token, '/webhooks', {
    method: 'POST',
    body: JSON.stringify({
      webhook: {
        name: env.brandName,
        url: cleanTarget,
        subscriptions: required,
      },
    }),
  });
  const id = Number(created?.payload?.webhook?.id ?? created?.id ?? 0);
  return { id, criado: true };
}

type ConversationList = {
  payload?: Array<{ id: number; inbox_id: number; status: string }>;
};

export async function sendMessageViaChatwoot(
  config: ChatwootConfig,
  nomeCliente: string,
  phone: string,
  content: string,
  /** Contato já resolvido antes (tabela contacts): pula busca e criação no Chatwoot. */
  hints?: { contactId?: number | null }
): Promise<{ conversaId: number; mensagemId: string; contactId: number }> {
  const e164 = phone.startsWith('+') ? phone : `+${phone}`;
  const inboxIdNum = Number(config.inboxId);
  const listConversations = (id: number) =>
    chatwootRequest<ConversationList>(
      config.url,
      config.accountId,
      config.token,
      `/contacts/${id}/conversations`
    );

  let contactId: number | undefined = hints?.contactId ?? undefined;
  let convList: ConversationList | undefined;

  // 1. Contato conhecido: vai direto às conversas. Se ele sumiu do Chatwoot (404), refaz a busca.
  if (contactId) {
    try {
      convList = await listConversations(contactId);
    } catch (err) {
      if (err instanceof ChatwootError && err.codigo === 404) {
        contactId = undefined;
      } else {
        throw err;
      }
    }
  }

  if (!contactId) {
    // 2. Buscar contato existente pelo telefone
    const search = await chatwootRequest<{ payload?: Array<{ id: number }> }>(
      config.url,
      config.accountId,
      config.token,
      `/contacts/search?q=${encodeURIComponent(e164)}`
    );
    contactId = search?.payload?.[0]?.id;

    // 3. Criar contato se não existir
    if (!contactId) {
      const created = await chatwootRequest<{
        id?: number;
        payload?: { contact?: { id?: number } };
      }>(config.url, config.accountId, config.token, '/contacts', {
        method: 'POST',
        body: JSON.stringify({
          inbox_id: inboxIdNum,
          name: nomeCliente || e164,
          phone_number: e164,
        }),
      });
      contactId = created?.payload?.contact?.id ?? created?.id;
    }

    if (!contactId) {
      throw new ChatwootError('Não foi possível localizar ou criar o contato no Chatwoot.', 422);
    }

    convList = await listConversations(contactId);
  }

  // 4. Conversa aberta nesta caixa de entrada
  const existingConv = (convList?.payload ?? []).find(
    (c) => Number(c.inbox_id) === inboxIdNum && c.status !== 'resolved'
  );
  let conversaId = existingConv?.id;

  // 5. Criar conversa se não houver aberta (se o contato veio de outra caixa e faltar vínculo, vincula na caixa atual)
  if (!conversaId) {
    const createConversation = () =>
      chatwootRequest<{ id?: number }>(
        config.url,
        config.accountId,
        config.token,
        '/conversations',
        {
          method: 'POST',
          body: JSON.stringify({
            inbox_id: inboxIdNum,
            contact_id: contactId,
            status: 'open',
          }),
        }
      );

    let newConv: { id?: number };
    try {
      newConv = await createConversation();
    } catch (err) {
      if (err instanceof ChatwootError && (err.codigo === 404 || err.codigo === 422)) {
        await chatwootRequest(
          config.url,
          config.accountId,
          config.token,
          `/contacts/${contactId}/contact_inboxes`,
          {
            method: 'POST',
            body: JSON.stringify({ inbox_id: inboxIdNum }),
          }
        );
        newConv = await createConversation();
      } else {
        throw err;
      }
    }
    conversaId = newConv?.id;
  }

  if (!conversaId) {
    throw new ChatwootError(
      'Não foi possível abrir a conversa na caixa do Chatwoot.',
      422
    );
  }

  // 6. Enviar mensagem de saída. Se a conexão cair aqui, não dá para saber se saiu.
  let msg: { id?: number };
  try {
    msg = await chatwootRequest<{ id?: number }>(
      config.url,
      config.accountId,
      config.token,
      `/conversations/${conversaId}/messages`,
      {
        method: 'POST',
        body: JSON.stringify({
          content,
          message_type: 'outgoing',
          private: false,
        }),
      }
    );
  } catch (err) {
    if (err instanceof ChatwootError && err.rede) {
      throw new ChatwootError(err.message, err.codigo, { rede: true, ambiguo: true });
    }
    throw err;
  }

  return {
    contactId,
    conversaId,
    mensagemId: `cw-${conversaId}-${msg?.id ?? Date.now()}`,
  };
}
