import { formatPhone, type CadenceType } from '@recado/shared';
import { apiRequest } from './api';

export interface SenderItem {
  id: string;
  principal: boolean;
  nomeCaixa: string;
  numero: string | null;
  inboxId: string;
  status: 'CONNECTED' | 'DISCONNECTED' | string;
  /** mock (demonstração) | chatwoot */
  provider: string;
  ativo: boolean;
  cadenciaPadrao: CadenceType;
  limiteDiario: number | null;
  enviadasHoje: number;
  pausaMotivo: string | null;
  proximoEnvioEm: number | null;
  contatos: number;
}

export interface OptOutItem {
  telefone: string;
  nome?: string;
  optOutEm?: number;
  mensagem?: string;
}

export type SenderSituation = 'enviando' | 'pausado' | 'desligado' | 'desconectado';

/** Situação do canal em uma palavra, na ordem do que mais importa para a operação. */
export function senderSituation(s: Pick<SenderItem, 'status' | 'ativo' | 'pausaMotivo'>): SenderSituation {
  if (s.status !== 'CONNECTED') return 'desconectado';
  if (!s.ativo) return 'desligado';
  if (s.pausaMotivo) return 'pausado';
  return 'enviando';
}

export const SENDER_SITUATION_LABELS: Record<SenderSituation, string> = {
  enviando: 'Pronto para enviar',
  pausado: 'Pausado',
  desligado: 'Desligado',
  desconectado: 'Desconectado',
};

/** O canal é o de demonstração (MockChannel): nada sai para fora. */
export function isMockSender(s: Pick<SenderItem, 'provider'>) {
  return s.provider === 'mock';
}

type SenderStatusInput = Pick<SenderItem, 'status' | 'ativo' | 'pausaMotivo' | 'limiteDiario' | 'enviadasHoje'> &
  Partial<Pick<SenderItem, 'provider'>>;

/** Chegou ao máximo de mensagens do dia (limite zero ou nulo = sem limite, como no painel). */
export function senderHitDailyLimit(s: Pick<SenderItem, 'limiteDiario' | 'enviadasHoje'>) {
  return s.limiteDiario ? s.enviadasHoje >= s.limiteDiario : false;
}

export type SenderTone = 'ok' | 'atencao' | 'erro' | 'neutro';

export interface SenderStatusLine {
  tom: SenderTone;
  /** Uma palavra, para o selo quando só há um número. */
  curto: string;
  /** O que aparece ao lado do número na lista. */
  detalhe: string;
}

const fmtInt = (n: number) => n.toLocaleString('pt-BR');

/** Como o canal aparece na lista da lateral e do radar: cor, palavra curta e detalhe. */
export function senderStatusLine(s: SenderStatusInput): SenderStatusLine {
  const situacao = senderSituation(s);
  if (situacao === 'desconectado') return { tom: 'erro', curto: 'Desconectado', detalhe: 'Desconectado' };
  if (situacao === 'desligado') return { tom: 'neutro', curto: 'Desligado', detalhe: 'Desligado' };
  if (situacao === 'pausado') return { tom: 'atencao', curto: 'Pausado', detalhe: 'Pausado' };
  if (s.limiteDiario && senderHitDailyLimit(s)) {
    return {
      tom: 'atencao',
      curto: 'Limite',
      detalhe: `Limite do dia · ${fmtInt(s.enviadasHoje)}/${fmtInt(s.limiteDiario)}`,
    };
  }
  return {
    tom: 'ok',
    curto: s.provider === 'mock' ? 'Demo' : 'Online',
    detalhe: s.limiteDiario
      ? `${fmtInt(s.enviadasHoje)}/${fmtInt(s.limiteDiario)} hoje`
      : `${fmtInt(s.enviadasHoje)} hoje`,
  };
}

export type SendersHealthLevel = 'ok' | 'atencao' | 'parado' | 'sem_numero';

export interface SendersHealth {
  nivel: SendersHealthLevel;
  /** Números ligados que podem enviar agora. */
  prontos: number;
  /** Números ligados (os desligados pelo operador não contam como problema). */
  total: number;
  /** Texto do selo no menu: "3/3", "Online", "Conectar"… */
  selo: string;
  /** Frase para o radar e para leitores de tela. */
  resumo: string;
  /** O que está fora do ar, em poucas palavras ("1 desconectado · 1 pausado"). */
  detalhe: string;
}

/** Classe de cor do selo (lateral, barra do celular e radar do dashboard). */
export const SENDERS_LEVEL_CLASS: Record<SendersHealthLevel, string> = {
  ok: 'ok',
  atencao: 'atencao',
  parado: 'erro',
  sem_numero: 'conectar',
};

/** "+5511900000001" → "(11) 90000-0001"; sem número cadastrado, avisa. */
export function senderPhoneLabel(numero: string | null) {
  return numero ? formatPhone(numero.replace(/\D/g, '')) : 'Sem número';
}

const SEM_NUMERO: SendersHealth = {
  nivel: 'sem_numero',
  prontos: 0,
  total: 0,
  selo: 'Conectar',
  resumo: 'Nenhum canal conectado',
  detalhe: 'Ligue uma caixa do Chatwoot na tela Canais',
};

const PROBLEMAS: Record<string, [string, string]> = {
  Desconectado: ['desconectado', 'desconectados'],
  Pausado: ['pausado', 'pausados'],
  Limite: ['no limite do dia', 'no limite do dia'],
};

/**
 * Saúde de todos os números juntos, para o selo do menu e o radar do dashboard.
 * `numeros` nulo = lista ainda não carregada: vale o que se sabe do número principal.
 */
export function sendersHealth(numeros: SenderStatusInput[] | null, principalConectado = false): SendersHealth {
  if (!numeros) {
    return principalConectado
      ? { nivel: 'ok', prontos: 1, total: 1, selo: 'Online', resumo: 'Canal pronto para enviar', detalhe: '' }
      : SEM_NUMERO;
  }
  if (!numeros.some((n) => n.status === 'CONNECTED')) return SEM_NUMERO;

  const linhas = numeros.filter((n) => n.ativo).map(senderStatusLine);
  const total = linhas.length;
  if (!total) {
    return {
      nivel: 'parado',
      prontos: 0,
      total: 0,
      selo: 'Desligado',
      resumo: 'Todos os canais estão desligados',
      detalhe: 'Ligue um canal para voltar a enviar',
    };
  }

  const prontos = linhas.filter((l) => l.tom === 'ok').length;
  const nivel: SendersHealthLevel = prontos === total ? 'ok' : prontos ? 'atencao' : 'parado';

  const contagem = new Map<string, number>();
  for (const l of linhas) {
    if (l.tom !== 'ok') contagem.set(l.curto, (contagem.get(l.curto) ?? 0) + 1);
  }
  const problemas = [...contagem].map(([curto, n]) => `${n} ${PROBLEMAS[curto][n > 1 ? 1 : 0]}`).join(' · ');

  let resumo = 'Nenhum canal enviando agora';
  if (nivel === 'ok') resumo = total === 1 ? 'Canal pronto para enviar' : `${total} canais prontos para enviar`;
  else if (nivel === 'atencao') resumo = `${prontos} de ${total} canais enviando`;

  return {
    nivel,
    prontos,
    total,
    selo: total === 1 ? linhas[0].curto : `${prontos}/${total}`,
    resumo,
    detalhe: problemas || (total > 1 ? 'Todos conectados e sem pausa' : ''),
  };
}

export function fetchSenders() {
  return apiRequest<{ numeros: SenderItem[] }>('/senders');
}

export function createSender(payload: {
  inboxId: string;
  cadenciaPadrao: CadenceType;
  limiteDiario?: number | null;
}) {
  return apiRequest<{ numero: SenderItem }>('/senders', {
    method: 'POST',
    body: JSON.stringify(payload),
  });
}

/** Rótulo do canal para escolher "Enviar por". */
export function senderOptionLabel(s: Pick<SenderItem, 'nomeCaixa' | 'numero' | 'status' | 'ativo' | 'pausaMotivo'>) {
  const situacao = senderSituation(s);
  return `${s.nomeCaixa}${s.numero ? ` · ${s.numero}` : ''}${situacao === 'enviando' ? '' : ` (${SENDER_SITUATION_LABELS[situacao].toLowerCase()})`}`;
}

export function updateSender(
  id: string,
  patch: { ativo?: boolean; cadenciaPadrao?: CadenceType; limiteDiario?: number | null; retomar?: boolean }
) {
  return apiRequest<{ numero: SenderItem }>(`/senders/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(patch),
  });
}

export function removeSender(id: string) {
  return apiRequest<{ ok: true }>(`/senders/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export function fetchOptOuts() {
  return apiRequest<{ total: number; contatos: OptOutItem[] }>('/contacts/opt-out');
}

export function addOptOut(telefone: string, motivo?: string) {
  return apiRequest<{ ok: true; canceladas: number }>(
    `/contacts/${encodeURIComponent(telefone)}/opt-out`,
    { method: 'POST', body: JSON.stringify(motivo ? { motivo } : {}) }
  );
}

export function removeOptOut(telefone: string) {
  return apiRequest<{ ok: true }>(`/contacts/${encodeURIComponent(telefone)}/opt-out`, {
    method: 'DELETE',
  });
}

export function refreshSender(id: string) {
  return apiRequest<{ numero: SenderItem }>(`/senders/${encodeURIComponent(id)}/refresh`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}
