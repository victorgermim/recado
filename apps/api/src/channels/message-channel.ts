/**
 * Adaptador de canal: o worker não sabe por onde a mensagem sai, só fala com esta interface.
 *
 * Implementações:
 *  - `MockChannel` (`provider = 'mock'`): padrão em dev e na demo. Não manda nada para fora e
 *    simula entrega, leitura e respostas para o painel mostrar o ciclo completo.
 *  - `ChatwootChannel` (`provider = 'chatwoot'`): envia por uma caixa de API do Chatwoot,
 *    de preferência ligada à WhatsApp Business Platform oficial (Cloud API).
 *
 * Um canal novo (ex.: Cloud API direta) só precisa implementar estes três métodos e lançar
 * `ChannelError` com `ambiguo`/`rede` corretos: a fila, a cadência, as retentativas e o estado
 * "incerto" continuam iguais.
 */

export type ChannelProvider = 'mock' | 'chatwoot';

export const CHANNEL_PROVIDERS: ChannelProvider[] = ['mock', 'chatwoot'];

export interface OutgoingMessage {
  nome: string;
  telefone: string;
  texto: string;
  /** Contato já resolvido no provedor (tabela contacts): evita uma busca por envio. */
  contactId?: number | null;
}

export interface SendReceipt {
  /** Identificador da mensagem no provedor (vai para `campaign_messages.wamid`). */
  mensagemId: string;
  conversaId: number;
  contactId: number;
}

/** `open`: pode enviar. `close`: o provedor diz que o canal não está disponível. */
export type ChannelState = 'open' | 'close';

export interface ChannelInfo {
  nomeCaixa: string;
  numero: string;
  state: ChannelState;
}

export interface ChannelConversationMessage {
  id: number;
  /** sent | delivered | read | failed (quando o provedor informa). */
  status?: string;
  messageType: 'incoming' | 'outgoing' | 'other';
  content: string;
  /** Segundos desde 1970 (como no Chatwoot). */
  createdAt: number;
  externalError?: string;
}

export interface MessageChannel {
  readonly provider: ChannelProvider;
  /** Envia uma mensagem. Falha sempre com `ChannelError`. */
  send(message: OutgoingMessage): Promise<SendReceipt>;
  /** Nome, número e estado do canal no provedor. */
  describe(): Promise<ChannelInfo>;
  /** Mensagens de uma conversa (status de entrega/leitura e respostas do cliente). */
  conversationMessages(conversaId: number): Promise<ChannelConversationMessage[]>;
}

export class ChannelError extends Error {
  codigo: number;
  /** A requisição nem chegou a ter resposta (DNS, conexão recusada, timeout). */
  rede: boolean;
  /** Falhou no passo final: a mensagem pode ter saído. Nunca reenviar automaticamente. */
  ambiguo: boolean;
  constructor(message: string, codigo = 500, opts?: { rede?: boolean; ambiguo?: boolean }) {
    super(message);
    this.name = 'ChannelError';
    this.codigo = codigo;
    this.rede = Boolean(opts?.rede);
    this.ambiguo = Boolean(opts?.ambiguo);
  }
}
