import type { AutomationId, CadenceType, CanalType, MessageStatus } from '@recado/shared';
import { apiRequest, API_URL } from './api';
import type { StatusCounts } from './formatters';

export interface CampaignSummary {
  id: string;
  nome: string;
  canal: CanalType;
  template: string;
  corpoCustomizado?: string;
  tipoAutomacao?: AutomationId | 'jornada';
  cadencia?: CadenceType;
  origem: string;
  criadaEm: number;
  agendadaPara?: number;
  precoUnitario: number;
  /** Pausada pelo operador: nada da fila sai até retomar. */
  pausada?: boolean;
  /** "Enviar por": número escolhido (vazio = automático). */
  senderId?: string;
  stats: StatusCounts;
}

export interface CampaignMessageItem {
  id: string;
  nome: string;
  telefone: string;
  variaveis: string[];
  checkin?: string;
  checkout?: string;
  agendadaPara?: number;
  /** Modelo/texto próprios da mensagem (listas com boas-vindas e volte-sempre juntos). */
  template?: string;
  corpoCustomizado?: string;
  tipo?: string;
  prioridade?: number;
  status: MessageStatus;
  tentativas?: number;
  erro?: { codigo: number; motivo: string };
  resposta?: string;
  wamid?: string;
  conversaChatwoot?: number;
  enviadaEm?: number;
  atualizado: number;
}

export interface CampaignDetail extends CampaignSummary {
  falhas: Array<{ codigo: number; motivo: string; qtd: number }>;
  temAgendamentoIndividual: boolean;
  /** Próximo envio agendado ainda na fila. */
  proximoEnvioEm?: number;
  /** Todos os itens na fila têm agendamento futuro (nenhum saindo agora). */
  aguardandoAgendamento?: boolean;
  /** Na jornada, quantidade de mensagens futuras por etapa que ainda podem ser adiantadas. */
  adiantaveis?: { boas_vindas: number; volte_sempre: number };
}

export interface CampaignListResponse {
  campanhas: CampaignSummary[];
  total: number;
  page: number;
  limit: number;
  resumo: {
    agendadas: { envios: number; mensagens: number };
    ativos: StatusCounts;
  };
}

export interface CampaignDetailResponse {
  campanha: CampaignDetail;
  mensagens: CampaignMessageItem[];
  totalFiltrado: number;
  page: number;
  limit: number;
}

function toQuery(params: Record<string, string | number | undefined>) {
  const qs = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== undefined && value !== '') qs.set(key, String(value));
  }
  const str = qs.toString();
  return str ? `?${str}` : '';
}

export function fetchCampaigns(page = 1, limit = 50) {
  return apiRequest<CampaignListResponse>(`/campaigns${toQuery({ page, limit })}`);
}

export function fetchCampaignDetail(
  id: string,
  params: { status?: MessageStatus | 'todos'; q?: string; page?: number; limit?: number } = {}
) {
  return apiRequest<CampaignDetailResponse>(
    `/campaigns/${encodeURIComponent(id)}${toQuery({
      status: params.status && params.status !== 'todos' ? params.status : undefined,
      q: params.q?.trim() || undefined,
      page: params.page,
      limit: params.limit,
    })}`
  );
}

export function setCampaignPaused(id: string, pausada: boolean) {
  return apiRequest<{ campanha: CampaignSummary }>(
    `/campaigns/${encodeURIComponent(id)}/${pausada ? 'pause' : 'resume'}`,
    { method: 'POST', body: JSON.stringify({}) }
  );
}

/** Adianta o envio inteiro (ou uma etapa específica na jornada). */
export function startCampaignNow(id: string, tipo?: 'boas_vindas' | 'volte_sempre') {
  return apiRequest<{ campanha: CampaignSummary }>(`/campaigns/${encodeURIComponent(id)}/start-now`, {
    method: 'POST',
    body: JSON.stringify(tipo ? { tipo } : {}),
  });
}

/** Cancela o que ainda não saiu; o que já foi enviado continua no histórico. */
/** Adianta uma mensagem agendada: sai à frente da fila, dentro do horário de envio. */
export function sendMessageNow(id: string) {
  return apiRequest<{ mensagem: CampaignMessageItem }>(`/messages/${encodeURIComponent(id)}/send-now`, {
    method: 'POST',
    body: JSON.stringify({}),
  });
}

export function cancelCampaign(id: string) {
  return apiRequest<{ cancelados: number; campanha: CampaignSummary }>(
    `/campaigns/${encodeURIComponent(id)}/cancel`,
    { method: 'POST', body: JSON.stringify({}) }
  );
}

/** Consulta o provedor agora para recuperar entregas, leituras e respostas deste envio. */
export function syncCampaignStatus(id: string) {
  return apiRequest<{ verificadas: number; atualizadas: number; campanha: CampaignSummary }>(
    `/campaigns/${encodeURIComponent(id)}/sync`,
    { method: 'POST', body: JSON.stringify({}) }
  );
}

/** Exclui o envio e todo o histórico dele (só administradores). */
export function deleteCampaign(id: string) {
  return apiRequest<{ ok: true }>(`/campaigns/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/** Há algo que ainda vai mudar sozinho (fila, envio em andamento ou progresso da simulação)? */
export function campaignIsActive(
  c: Pick<CampaignSummary, 'agendadaPara' | 'stats' | 'pausada'>,
  now = Date.now()
) {
  if (c.pausada) return false;
  if (c.agendadaPara && c.agendadaPara > now) return false;
  const s = c.stats;
  return (s.na_fila ?? 0) + (s.enviando ?? 0) + (s.enviado ?? 0) + (s.entregue ?? 0) > 0;
}

/** Baixa o CSV gerado no servidor (com todas as mensagens, não só a página exibida). */
export async function downloadCampaignReport(id: string, nome: string) {
  const res = await fetch(`${API_URL}/campaigns/${encodeURIComponent(id)}/report.csv`, {
    credentials: 'include',
    headers: { 'X-Requested-With': 'recado' },
  });
  if (!res.ok) throw new Error(`Não foi possível gerar o relatório (HTTP ${res.status}).`);
  const blob = await res.blob();
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${nome.replace(/\W+/g, '-')}-relatorio.csv`;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
