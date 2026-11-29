import {
  ChatwootConfig,
  getChatwootConversationMessages,
  getChatwootInboxDetails,
  sendMessageViaChatwoot,
} from '../services/chatwoot.service.js';
import {
  ChannelConversationMessage,
  ChannelInfo,
  MessageChannel,
  OutgoingMessage,
  SendReceipt,
} from './message-channel.js';

/**
 * Envia por uma caixa de API do Chatwoot. As respostas caem na mesma caixa, onde a equipe
 * atende; o webhook (`/api/webhooks/chatwoot`) e a sincronização periódica trazem de volta
 * entregas, leituras e respostas. Recomendado: caixa ligada à WhatsApp Business Platform
 * oficial (Cloud API), que tem consentimento, modelos aprovados e opt-out como regra.
 */
export class ChatwootChannel implements MessageChannel {
  readonly provider = 'chatwoot' as const;

  constructor(private readonly config: ChatwootConfig) {}

  send(message: OutgoingMessage): Promise<SendReceipt> {
    return sendMessageViaChatwoot(this.config, message.nome, message.telefone, message.texto, {
      contactId: message.contactId,
    });
  }

  async describe(): Promise<ChannelInfo> {
    const inbox = await getChatwootInboxDetails(this.config);
    return {
      nomeCaixa: inbox.nomeCaixa,
      numero: inbox.numero,
      // O Chatwoot marca a caixa quando o provedor exige nova autorização (ex.: token da Meta vencido).
      state: inbox.reautorizar ? 'close' : 'open',
    };
  }

  conversationMessages(conversaId: number): Promise<ChannelConversationMessage[]> {
    return getChatwootConversationMessages(this.config, conversaId);
  }
}
