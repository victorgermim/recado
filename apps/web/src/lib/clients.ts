import type { CadenceType, MessageStatus } from '@recado/shared';
import { apiRequest } from './api';
import type { CampaignSummary } from './campaigns';

export interface Reserva {
  id: string;
  nomeCliente: string;
  unidade?: string;
  inicio?: string;
  fim?: string;
  horario?: string;
  servico?: string;
  observacao?: string;
  dadosExtras: Record<string, string>;
  campanhaId?: string;
  criadaEm: number;
}

export interface Cliente {
  telefone: string;
  nome?: string;
  email?: string;
  /** Mascarado para quem não é admin. */
  documento?: string;
  origemCliente?: string;
  observacoes?: string;
  etiquetas: string[];
  camposExtras: Record<string, string | number | null>;
  optOut: boolean;
  temWhatsapp?: boolean;
  senderId?: string;
  ultimoEnvioEm?: number;
  ultimaRespostaEm?: number;
  criadoEm: number;
}

export interface ClienteResumo extends Cliente {
  reservas: number;
  ultimaReserva?: Reserva;
  envioPendente?: { quantidade: number; proximoEm?: number };
}

export interface MensagemCliente {
  id: string;
  campanhaId: string;
  campanhaNome: string;
  template: string;
  tipo?: string;
  nome: string;
  status: MessageStatus;
  agendadaPara?: number;
  enviadaEm?: number;
  resposta?: string;
  erro?: string;
  prioridade: number;
}

export interface CampoCliente {
  id: string;
  chave: string;
  rotulo: string;
  tipo: 'texto' | 'numero' | 'data' | 'lista';
  opcoes: string[];
  ordem: number;
  ativo: boolean;
}

export interface ClienteFiltros {
  q?: string;
  etiqueta?: string;
  origemCliente?: string;
  page?: number;
  limit?: number;
}

export function fetchClientes(filtros: ClienteFiltros = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(filtros)) {
    if (String(value ?? '').trim()) params.set(key, String(value).trim());
  }
  const qs = params.toString();
  return apiRequest<{ clientes: ClienteResumo[]; total: number; page: number; limit: number }>(
    `/contacts${qs ? `?${qs}` : ''}`
  );
}

export function fetchCliente(telefone: string) {
  return apiRequest<{ cliente: Cliente; reservas: Reserva[]; mensagens: MensagemCliente[] }>(
    `/contacts/${encodeURIComponent(telefone)}`
  );
}

export type ClienteEdicao = Partial<
  Pick<Cliente, 'nome' | 'email' | 'documento' | 'origemCliente' | 'observacoes' | 'etiquetas' | 'camposExtras'>
>;

export type NovoClienteInput = { nome: string; telefone: string } & Omit<ClienteEdicao, 'nome'>;

export function createCliente(dados: NovoClienteInput) {
  return apiRequest<{ cliente: Cliente }>('/contacts', {
    method: 'POST',
    body: JSON.stringify(dados),
  });
}

export function updateCliente(telefone: string, dados: ClienteEdicao) {
  return apiRequest<{ cliente: Cliente }>(`/contacts/${encodeURIComponent(telefone)}`, {
    method: 'PATCH',
    body: JSON.stringify(dados),
  });
}

export function deleteClienteLgpd(telefone: string) {
  return apiRequest<{ ok: true; optOutMantido: boolean }>(`/contacts/${encodeURIComponent(telefone)}`, {
    method: 'DELETE',
  });
}

export function fetchCamposCliente() {
  return apiRequest<{ campos: CampoCliente[] }>('/contact-fields');
}

export function createCampoCliente(dados: { rotulo: string; tipo: CampoCliente['tipo']; opcoes?: string[] }) {
  return apiRequest<{ campo: CampoCliente }>('/contact-fields', { method: 'POST', body: JSON.stringify(dados) });
}

export function updateCampoCliente(id: string, dados: Partial<Pick<CampoCliente, 'rotulo' | 'opcoes' | 'ordem' | 'ativo'>>) {
  return apiRequest<{ campo: CampoCliente }>(`/contact-fields/${encodeURIComponent(id)}`, {
    method: 'PATCH',
    body: JSON.stringify(dados),
  });
}

export function deleteCampoCliente(id: string) {
  return apiRequest<{ ok: true }>(`/contact-fields/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

export interface EnvioIndividual {
  template: string;
  variaveis?: string[];
  corpoCustomizado?: string | null;
  senderId?: string | null;
}

/** Mensagem nova só para este cliente (sai à frente da fila, dentro do horário de envio). */
export function enviarMensagemIndividual(telefone: string, dados: EnvioIndividual) {
  return apiRequest<{ mensagem: { id: string }; campanha: CampaignSummary }>(
    `/contacts/${encodeURIComponent(telefone)}/messages`,
    { method: 'POST', body: JSON.stringify(dados) }
  );
}

// ---------- Importação de listas ----------

export interface LinhaImportacao {
  nome: string;
  telefone: string;
  unidade?: string;
  inicio?: string;
  fim?: string;
  horario?: string;
  servico?: string;
  observacao?: string;
  extras?: Record<string, string>;
  variaveis?: string[];
}

export interface Importacao {
  nome: string;
  origem?: string;
  modo: 'jornada' | 'unico';
  cadencia: CadenceType;
  senderId?: string | null;
  template?: string;
  corpoCustomizado?: string | null;
  agendadaPara?: number | null;
  duplicatas?: 'pular' | 'incluir';
  etapas?: Array<'boas_vindas' | 'volte_sempre'>;
  apenasAtualizar?: boolean;
  linhas: LinhaImportacao[];
}

export type SituacaoEnvio = 'ok' | 'atrasada' | 'duplicata' | 'repetida' | 'expirada' | 'sem_dados' | 'opt_out';

export interface PreviaImportacao {
  resumo: {
    linhas: number;
    invalidas: number;
    clientes: number;
    clientesNovos: number;
    envios: number;
    porTipo: { boas_vindas: number; volte_sempre: number; unico: number };
    primeiroEnvio: number | null;
    ultimoEnvio: number | null;
  } & Record<SituacaoEnvio, number>;
  atencao: Array<{
    linha: number;
    telefone: string;
    nome: string;
    tipo: 'boas_vindas' | 'volte_sempre' | 'unico';
    template: string;
    agendadaPara?: number;
    situacao: SituacaoEnvio;
    duplicataDe?: { campanhaId: string; campanhaNome: string; status: string };
  }>;
}

export function previewImportacao(dados: Importacao) {
  return apiRequest<PreviaImportacao>('/imports/preview', { method: 'POST', body: JSON.stringify(dados) });
}

export function criarImportacao(dados: Importacao) {
  return apiRequest<{
    campanha: CampaignSummary | null;
    atualizados: { clientes: number; reservasNovas: number };
  }>('/imports', { method: 'POST', body: JSON.stringify(dados) });
}

/** Texto curto para cada situação da prévia. */
export const SITUACAO_LABELS: Record<SituacaoEnvio, string> = {
  ok: 'Agendado',
  atrasada: 'Horário já passou: sai assim que possível',
  duplicata: 'Já agendado ou enviado antes',
  repetida: 'Repetido na própria lista',
  expirada: 'Data já passou: não será enviado',
  sem_dados: 'Faltam dados para a mensagem',
  opt_out: 'Pediu para não receber',
};
