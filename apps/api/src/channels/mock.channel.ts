import {
  ChannelConversationMessage,
  ChannelError,
  ChannelInfo,
  MessageChannel,
  OutgoingMessage,
  SendReceipt,
} from './message-channel.js';

/**
 * Canal de demonstração. Nada sai da máquina: o "envio" fica guardado em memória e a linha do
 * tempo de cada mensagem (entregue, lida, respondida) é simulada a partir do horário do envio.
 * O worker trata o mock como qualquer canal real, então a demo exercita a fila, a cadência, a
 * janela de envio, o limite diário, as retentativas e a sincronização de status de verdade.
 *
 * O resultado de cada mensagem é determinístico pelo telefone (a mesma lista sempre dá o mesmo
 * resultado), na proporção de 20 partes:
 *   1 recusada pelo canal (falha permanente) · 1 responde pedindo para sair (opt-out) ·
 *   5 respondem · 3 só entregues · 10 lidas.
 */

/** Segundos depois do envio em que cada etapa acontece. */
export const MOCK_TIMELINE_S = { entregue: 4, lido: 15, resposta: 30 };

export const MOCK_REPLIES = [
  'Obrigado! Chego por volta das 15h.',
  'Perfeito, obrigado pelo aviso.',
  'Vocês têm estacionamento?',
  'Nota 10, voltaremos!',
  'Confirmado 👍',
];

export const MOCK_OPT_OUT_REPLY = 'SAIR';

type MockOutcome = 'recusada' | 'opt_out' | 'respondida' | 'entregue' | 'lida';

interface MockSent {
  id: number;
  conversaId: number;
  texto: string;
  enviadaEmMs: number;
  outcome: Exclude<MockOutcome, 'recusada'>;
  resposta: string | null;
}

/** Estado do processo: o worker cria um canal por envio, mas as conversas são compartilhadas. */
const conversasPorTelefone = new Map<string, number>();
const enviadas = new Map<number, MockSent[]>();
let sequencia = 0;

export function resetMockChannelState() {
  conversasPorTelefone.clear();
  enviadas.clear();
  sequencia = 0;
}

/** Hash FNV-1a de 32 bits: estável entre execuções e sem dependência. */
export function phoneHash(telefone: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < telefone.length; i++) {
    h ^= telefone.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h;
}

export function mockOutcome(telefone: string): MockOutcome {
  const parte = phoneHash(telefone) % 20;
  if (parte === 0) return 'recusada';
  if (parte === 1) return 'opt_out';
  if (parte <= 6) return 'respondida';
  if (parte <= 9) return 'entregue';
  return 'lida';
}

function nextId(random: () => number): number {
  // Começa num ponto sorteado para não repetir ids de uma execução anterior (que ficam no banco).
  if (sequencia === 0) sequencia = 100_000 + Math.floor(random() * 1_000_000_000);
  return ++sequencia;
}

export class MockChannel implements MessageChannel {
  readonly provider = 'mock' as const;
  private readonly nome: string;
  private readonly numero: string;
  private readonly now: () => number;
  private readonly random: () => number;

  constructor(opts?: { nome?: string | null; numero?: string | null; now?: () => number; random?: () => number }) {
    this.nome = opts?.nome || 'Canal de demonstração';
    this.numero = opts?.numero || '';
    this.now = opts?.now ?? Date.now;
    this.random = opts?.random ?? Math.random;
  }

  async send(message: OutgoingMessage): Promise<SendReceipt> {
    const outcome = mockOutcome(message.telefone);
    if (outcome === 'recusada') {
      throw new ChannelError('Número recusado pelo canal de demonstração (falha simulada).', 400);
    }
    let conversaId = conversasPorTelefone.get(message.telefone);
    if (!conversaId) {
      conversaId = nextId(this.random);
      conversasPorTelefone.set(message.telefone, conversaId);
    }
    const id = nextId(this.random);
    const resposta =
      outcome === 'opt_out'
        ? MOCK_OPT_OUT_REPLY
        : outcome === 'respondida'
        ? MOCK_REPLIES[phoneHash(`${message.telefone}:${id}`) % MOCK_REPLIES.length]
        : null;
    const lista = enviadas.get(conversaId) ?? [];
    lista.push({ id, conversaId, texto: message.texto, enviadaEmMs: this.now(), outcome, resposta });
    enviadas.set(conversaId, lista);
    return { mensagemId: `mock-${conversaId}-${id}`, conversaId, contactId: conversaId };
  }

  async describe(): Promise<ChannelInfo> {
    return { nomeCaixa: this.nome, numero: this.numero, state: 'open' };
  }

  async conversationMessages(conversaId: number): Promise<ChannelConversationMessage[]> {
    const agora = this.now();
    const out: ChannelConversationMessage[] = [];
    for (const m of enviadas.get(conversaId) ?? []) {
      const passados = (agora - m.enviadaEmMs) / 1000;
      const enviadaEm = Math.floor(m.enviadaEmMs / 1000);
      let status = 'sent';
      if (passados >= MOCK_TIMELINE_S.entregue) status = 'delivered';
      if (m.outcome !== 'entregue' && passados >= MOCK_TIMELINE_S.lido) status = 'read';
      out.push({ id: m.id, status, messageType: 'outgoing', content: m.texto, createdAt: enviadaEm });
      if (m.resposta && passados >= MOCK_TIMELINE_S.resposta) {
        out.push({
          id: -m.id,
          messageType: 'incoming',
          content: m.resposta,
          createdAt: enviadaEm + MOCK_TIMELINE_S.resposta,
        });
      }
    }
    return out;
  }
}
