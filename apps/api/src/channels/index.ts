import { decryptSecret } from '../config/crypto.js';
import { env } from '../config/env.js';
import { ChatwootChannel } from './chatwoot.channel.js';
import { MessageChannel } from './message-channel.js';
import { MockChannel } from './mock.channel.js';

export * from './message-channel.js';
export { ChatwootChannel } from './chatwoot.channel.js';
export { MockChannel, resetMockChannelState } from './mock.channel.js';

/** O que o adaptador precisa de uma linha de `whatsapp_connections`. */
export interface ChannelConnection {
  provider: string;
  url: string;
  accountId: string;
  inboxId: string;
  /** Token criptografado em repouso (ou vazio: usa CHATWOOT_API_TOKEN). */
  token: string;
  nomeCaixa?: string | null;
  numero?: string | null;
}

/** Escolhe a implementação do canal. Sem token, o canal do Chatwoot não existe (devolve null). */
export function channelFor(conn: ChannelConnection): MessageChannel | null {
  if (conn.provider === 'mock') {
    return new MockChannel({ nome: conn.nomeCaixa, numero: conn.numero });
  }
  const token = decryptSecret(conn.token) || env.chatwootApiToken;
  if (!conn.url || !token) return null;
  return new ChatwootChannel({ url: conn.url, accountId: conn.accountId, inboxId: conn.inboxId, token });
}

/** Canal do Chatwoot montado só com o .env (mensagens cujo canal foi removido do painel). */
export function envChatwootChannel(): MessageChannel | null {
  return channelFor({
    provider: 'chatwoot',
    url: env.chatwootUrl,
    accountId: env.chatwootAccountId,
    inboxId: env.chatwootInboxId,
    token: '',
  });
}
