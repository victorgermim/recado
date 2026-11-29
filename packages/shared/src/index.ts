export type CanalType = 'chatwoot' | 'meta';
export type CadenceType = 'rapida' | 'segura' | 'conservadora';
export type TemplateCategory = 'OPERACIONAL' | 'COMERCIAL' | 'UTILITY' | 'MARKETING';
export type TemplateStatus = 'PRONTO' | 'APPROVED' | 'PENDING' | 'REJECTED' | 'PAUSED';
export type AutomationId = 'boas_vindas' | 'volte_sempre';
export type MessageStatus =
  | 'na_fila'
  | 'enviando'
  | 'enviado'
  | 'entregue'
  | 'lido'
  | 'respondido'
  | 'falhou'
  | 'incerto'
  | 'cancelado';

export const MESSAGE_STATUSES: MessageStatus[] = [
  'na_fila',
  'enviando',
  'enviado',
  'entregue',
  'lido',
  'respondido',
  'falhou',
  'incerto',
  'cancelado',
];

/** Estados em que a mensagem saiu (ou pode ter saído) pelo canal. */
export const SENT_STATUSES: MessageStatus[] = ['enviado', 'entregue', 'lido', 'respondido', 'incerto'];

/** Estados que ainda vão mudar sem intervenção humana. */
export const PENDING_STATUSES: MessageStatus[] = ['na_fila', 'enviando'];

export interface SpreadsheetColumnDef {
  chave: string;
  rotulo: string;
  obrigatorio: boolean;
  sinonimos: string[];
}

/**
 * Cabeçalhos das primeiras listas, vindas de hotelaria e turismo, aceitos por compatibilidade: uma
 * planilha antiga com "checkin", "checkout", "hotel", "passeio" ou "voo" continua sendo mapeada sozinha.
 */
const SINONIMOS_LEGADOS = {
  nome: ['hospede'],
  unidade: ['hotel', 'hospedagem', 'pousada', 'resort'],
  inicio: ['checkin', 'check in', 'data checkin'],
  fim: ['checkout', 'check out', 'data checkout'],
  data: ['data passeio'],
  servico: ['passeio', 'tour'],
  observacao: ['voo', 'voo chegada', 'numero voo'],
};

export const SPREADSHEET_COLUMNS: SpreadsheetColumnDef[] = [
  {
    chave: 'nome',
    rotulo: 'Nome do cliente',
    obrigatorio: true,
    sinonimos: ['nome', 'cliente', 'pax', 'nome completo', 'paciente', 'aluno', ...SINONIMOS_LEGADOS.nome],
  },
  {
    chave: 'telefone',
    rotulo: 'Telefone (WhatsApp)',
    obrigatorio: true,
    sinonimos: ['telefone', 'celular', 'whatsapp', 'fone', 'tel', 'contato'],
  },
  {
    chave: 'unidade',
    rotulo: 'Unidade / local',
    obrigatorio: false,
    sinonimos: ['unidade', 'local', 'filial', 'loja', 'estabelecimento', 'empresa', ...SINONIMOS_LEGADOS.unidade],
  },
  {
    chave: 'inicio',
    rotulo: 'Data de início',
    obrigatorio: false,
    sinonimos: [
      'inicio',
      'data inicio',
      'data de inicio',
      'entrada',
      'data entrada',
      'chegada',
      'data chegada',
      ...SINONIMOS_LEGADOS.inicio,
    ],
  },
  {
    chave: 'fim',
    rotulo: 'Data de fim',
    obrigatorio: false,
    sinonimos: [
      'fim',
      'data fim',
      'data de fim',
      'termino',
      'data termino',
      'saida',
      'data saida',
      'retorno',
      'data retorno',
      ...SINONIMOS_LEGADOS.fim,
    ],
  },
  {
    chave: 'data',
    rotulo: 'Data do serviço',
    obrigatorio: false,
    sinonimos: ['data', 'dia', 'data servico', 'data do servico', 'data atendimento', ...SINONIMOS_LEGADOS.data],
  },
  {
    chave: 'horario',
    rotulo: 'Horário',
    obrigatorio: false,
    sinonimos: ['horario', 'hora', 'horario saida'],
  },
  {
    chave: 'servico',
    rotulo: 'Serviço',
    obrigatorio: false,
    sinonimos: ['servico', 'procedimento', 'aula', 'curso', 'produto', ...SINONIMOS_LEGADOS.servico],
  },
  {
    chave: 'observacao',
    rotulo: 'Observação',
    obrigatorio: false,
    sinonimos: ['observacao', 'obs', 'detalhe', 'detalhes', ...SINONIMOS_LEGADOS.observacao],
  },
];

export interface CadenceConfigItem {
  rotulo: string;
  descricao: string;
  /** Segundos entre duas mensagens do mesmo canal (para estimar a duração de um envio). */
  segMedio: number;
  /** Intervalo fixo entre duas mensagens do mesmo canal. */
  intervaloMs: number;
}

/**
 * Ritmo de envio por canal. É um limite de vazão, fixo e previsível: respeita o limite de
 * mensagens do provedor e espalha as respostas no tempo, para a equipe conseguir atender.
 */
export const CADENCE_CONFIG: Record<CadenceType, CadenceConfigItem> = {
  rapida: {
    rotulo: 'Rápido (1 mensagem a cada 3 s)',
    descricao: 'Para avisos curtos e urgentes a poucas pessoas.',
    segMedio: 3,
    intervaloMs: 3_000,
  },
  segura: {
    rotulo: 'Normal (1 mensagem a cada 10 s · recomendado)',
    descricao: 'Ritmo constante: respeita o limite do provedor e dá tempo à equipe para atender as respostas.',
    segMedio: 10,
    intervaloMs: 10_000,
  },
  conservadora: {
    rotulo: 'Lento (1 mensagem a cada 30 s)',
    descricao: 'Para listas grandes ou equipes pequenas atendendo as respostas.',
    segMedio: 30,
    intervaloMs: 30_000,
  },
};

export const MESSAGE_STATUS_LABELS: Record<MessageStatus, string> = {
  na_fila: 'Na fila',
  enviando: 'Enviando',
  enviado: 'Enviado',
  entregue: 'Entregue',
  lido: 'Lido',
  respondido: 'Respondeu',
  falhou: 'Não entregue',
  incerto: 'Verificar',
  cancelado: 'Cancelado',
};

export const CATEGORY_LABELS: Record<TemplateCategory, string> = {
  UTILITY: 'Aviso',
  MARKETING: 'Promoção',
  OPERACIONAL: 'Operacional',
  COMERCIAL: 'Relacionamento',
};

export const CHANNEL_LABELS: Record<CanalType, string> = {
  chatwoot: 'Chatwoot',
  meta: 'WhatsApp Cloud API',
};

export const TEMPLATE_STATUS_LABELS: Record<TemplateStatus, string> = {
  APPROVED: 'Liberada',
  PRONTO: 'Pronta para uso',
  PENDING: 'Em revisão',
  REJECTED: 'Ajustar texto',
  PAUSED: 'Pausada',
};

export const UNIT_PRICES: Record<TemplateCategory, number> = {
  UTILITY: 0.04,
  MARKETING: 0.34,
  OPERACIONAL: 0,
  COMERCIAL: 0,
};

export function normalizeColumnHeader(header: string): string {
  return header
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[_\-.]+/g, ' ')
    .trim();
}

export function autoMapColumns(headers: string[]): Record<string, string | undefined> {
  const mapped: Record<string, string | undefined> = {};
  for (const col of SPREADSHEET_COLUMNS) {
    const match = headers.find((h) => col.sinonimos.includes(normalizeColumnHeader(h)));
    if (match) {
      mapped[col.chave] = match;
    }
  }
  return mapped;
}

export interface PhoneValidationResult {
  numero: string;
  erro?: string;
  aviso?: string;
}

export function validateAndNormalizePhone(raw: string): PhoneValidationResult {
  const hasExplicitPlus = (raw || '').trim().startsWith('+');
  let digits = (raw || '').replace(/\D/g, '');
  if (!digits) {
    return { numero: '', erro: 'Sem telefone' };
  }
  digits = digits.replace(/^0+/, '');
  if (digits.length < 10) {
    return { numero: digits, erro: 'Telefone incompleto' };
  }
  if (hasExplicitPlus && !digits.startsWith('55')) {
    return { numero: digits, aviso: 'Número estrangeiro: confira o DDI' };
  }
  if (digits.length === 10 || digits.length === 11) {
    digits = '55' + digits;
  }
  if (!digits.startsWith('55')) {
    return { numero: digits, aviso: 'Número estrangeiro: confira o DDI' };
  }
  if (digits.length !== 12 && digits.length !== 13) {
    return { numero: digits, erro: 'Telefone incompleto' };
  }
  if (digits.length === 13 && digits[4] !== '9') {
    return { numero: digits, erro: 'Celular deve começar com 9' };
  }
  if (digits.length === 12 && /[6-9]/.test(digits[4])) {
    digits = digits.slice(0, 4) + '9' + digits.slice(4);
  } else if (digits.length === 12) {
    return { numero: digits, aviso: 'Parece telefone fixo: provavelmente sem WhatsApp' };
  }
  return { numero: digits };
}

export function formatPhone(phone: string): string {
  const match = (phone || '').match(/^55(\d{2})(\d{4,5})(\d{4})$/);
  return match ? `(${match[1]}) ${match[2]}-${match[3]}` : phone ? `+${phone}` : '';
}

export function parseSpreadsheetDate(raw?: string | null): Date | null {
  if (!raw) return null;
  const trimmed = raw.trim();

  const brMatch = trimmed.match(/^(\d{1,2})[/\-](\d{1,2})[/\-](\d{2,4})$/);
  if (brMatch) {
    const day = Number(brMatch[1]);
    const month = Number(brMatch[2]) - 1;
    const year = brMatch[3].length === 2 ? 2000 + Number(brMatch[3]) : Number(brMatch[3]);
    const date = new Date(year, month, day, 9, 0, 0, 0);
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month ||
      date.getDate() !== day
    ) {
      return null;
    }
    return date;
  }

  const isoMatch = trimmed.match(/^(\d{4})[/\-](\d{1,2})[/\-](\d{1,2})/);
  if (isoMatch) {
    const year = Number(isoMatch[1]);
    const month = Number(isoMatch[2]) - 1;
    const day = Number(isoMatch[3]);
    const date = new Date(year, month, day, 9, 0, 0, 0);
    if (
      Number.isNaN(date.getTime()) ||
      date.getFullYear() !== year ||
      date.getMonth() !== month ||
      date.getDate() !== day
    ) {
      return null;
    }
    return date;
  }

  return null;
}

export function calculateAutomationTimestamp(
  dateStr: string | undefined,
  direction: 'antes' | 'depois',
  days: number,
  timeStr: string
): number | null {
  const baseDate = parseSpreadsheetDate(dateStr);
  if (!baseDate) return null;

  const [hours, minutes] = (timeStr || '09:00').split(':').map(Number);
  const offsetDays = direction === 'antes' ? -Math.abs(days) : Math.abs(days);

  return new Date(
    baseDate.getFullYear(),
    baseDate.getMonth(),
    baseDate.getDate() + offsetDays,
    Number.isFinite(hours) ? hours : 9,
    Number.isFinite(minutes) ? minutes : 0,
    0,
    0
  ).getTime();
}

/** Dia/mês/ano de uma data da planilha (dd/mm/aaaa ou aaaa-mm-dd), sem fuso. Mês de 0 a 11. */
export function parseDateParts(raw?: string | null): { ano: number; mes: number; dia: number } | null {
  const date = parseSpreadsheetDate(raw);
  if (!date) return null;
  return { ano: date.getFullYear(), mes: date.getMonth(), dia: date.getDate() };
}

/** Data da planilha como "aaaa-mm-dd" (vazio se não for data válida). */
export function toIsoDate(raw?: string | null): string {
  const parts = parseDateParts(raw);
  if (!parts) return '';
  return `${parts.ano}-${String(parts.mes + 1).padStart(2, '0')}-${String(parts.dia).padStart(2, '0')}`;
}

const offsetFormatters = new Map<string, Intl.DateTimeFormat>();
const isoDayFormatters = new Map<string, Intl.DateTimeFormat>();
const hmFormatters = new Map<string, Intl.DateTimeFormat>();

function cachedFormatter(
  cache: Map<string, Intl.DateTimeFormat>,
  locale: string,
  timeZone: string,
  opts: Intl.DateTimeFormatOptions
): Intl.DateTimeFormat {
  let fmt = cache.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat(locale, { timeZone, ...opts });
    cache.set(timeZone, fmt);
  }
  return fmt;
}

function timeZoneOffsetMs(instant: number, timeZone: string): number {
  const parts = cachedFormatter(offsetFormatters, 'en-US', timeZone, {
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(new Date(instant));
  const get = (type: string) => Number(parts.find((p) => p.type === type)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(instant / 1000) * 1000;
}

/**
 * Instante absoluto de uma data/hora "de parede" num fuso (ex.: 29/11 09:00 em America/Sao_Paulo).
 * Não depende do fuso da máquina que roda o código. Dia fora do mês (ex.: 32) vira o mês seguinte.
 */
export function zonedTimeToUtc(
  ano: number,
  mes: number,
  dia: number,
  hora: number,
  minuto: number,
  timeZone: string
): number {
  const guess = Date.UTC(ano, mes, dia, hora, minuto);
  const offset = timeZoneOffsetMs(guess, timeZone);
  const instant = guess - offset;
  const offsetAfter = timeZoneOffsetMs(instant, timeZone);
  return offsetAfter === offset ? instant : guess - offsetAfter;
}

/** "aaaa-mm-dd" de hoje no fuso informado. */
export function todayIsoInTimezone(now: Date, timeZone: string): string {
  return cachedFormatter(isoDayFormatters, 'en-CA', timeZone, {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(now);
}

/**
 * Horário de envio de uma regra de automação (ex.: 1 dia antes do início às 09:00), calculado no
 * fuso da operação. Substitui `calculateAutomationTimestamp`, que usa o fuso de quem roda o código.
 */
export function automationTimestampInZone(
  dateStr: string | undefined | null,
  direction: 'antes' | 'depois',
  days: number,
  timeStr: string,
  timeZone: string
): number | null {
  const parts = parseDateParts(dateStr);
  if (!parts) return null;
  const [hours, minutes] = (timeStr || '09:00').split(':').map(Number);
  const offsetDays = direction === 'antes' ? -Math.abs(days) : Math.abs(days);
  return zonedTimeToUtc(
    parts.ano,
    parts.mes,
    parts.dia + offsetDays,
    Number.isFinite(hours) ? hours : 9,
    Number.isFinite(minutes) ? minutes : 0,
    timeZone
  );
}

/**
 * Identifica "a mesma mensagem para a mesmo atendimento": telefone + início + fim + ID
 * (ID da regra `boas_vindas`/`volte_sempre` na jornada, ou ID do modelo nos envios avulsos).
 * Quem volta noutra data gera outra chave. Sem nenhuma data, só o telefone e o ID contam.
 */
export function buildDuplicateKey(
  telefone: string,
  inicio: string | undefined | null,
  fim: string | undefined | null,
  identificador: string
): string {
  return `${telefone}|${toIsoDate(inicio)}|${toIsoDate(fim)}|${identificador}`;
}

/** A chave não tem início nem fim (lista sem datas). */
export function duplicateKeyHasDates(chave: string): boolean {
  const [, inicio, fim] = chave.split('|');
  return Boolean(inicio || fim);
}

/**
 * Valores das variáveis de um modelo a partir dos dados do cliente: `nome` vira o primeiro nome;
 * as demais usam a coluna de mesmo nome.
 */
export function buildTemplateVariables(
  valores: Record<string, string | null | undefined>,
  variaveis: string[]
): string[] {
  return variaveis.map((v) => {
    if (v === 'nome') return (valores.nome ?? '').trim().split(/\s+/)[0] || '';
    return valores[v] ?? '';
  });
}

export function interpolateMessage(body: string, variables: string[]): string {
  return (body || '').replace(/\{\{(\d+)\}\}/g, (_, index) => {
    const val = variables[Number(index) - 1];
    return val !== undefined && val !== '' ? val : `{{${index}}}`;
  });
}

/** Hora e minuto locais de `date` no fuso informado (ex.: America/Sao_Paulo), em minutos desde 00:00. */
export function minutesOfDayInTimezone(date: Date, timeZone: string): number {
  const parts = cachedFormatter(hmFormatters, 'en-GB', timeZone, {
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(date);
  const hour = Number(parts.find((p) => p.type === 'hour')!.value);
  const minute = Number(parts.find((p) => p.type === 'minute')!.value);
  return hour * 60 + minute;
}

function parseHHMM(value: string): number {
  const [h, m] = value.split(':').map(Number);
  return (Number.isFinite(h) ? h : 0) * 60 + (Number.isFinite(m) ? m : 0);
}

/**
 * Diz se `date` está dentro da janela de envio (ex.: 08:00 às 20:00 no horário de Brasília).
 * Janela que cruza a meia-noite (ex.: 22:00-06:00) também é aceita. `null` = sem janela.
 */
export function isWithinSendWindow(
  date: Date,
  window: { inicio: string; fim: string } | null,
  timeZone = 'America/Sao_Paulo'
): boolean {
  if (!window) return true;
  const now = minutesOfDayInTimezone(date, timeZone);
  const start = parseHHMM(window.inicio);
  const end = parseHHMM(window.fim);
  if (start === end) return true;
  return start < end ? now >= start && now < end : now >= start || now < end;
}

/** Início do dia (00:00) no fuso informado, como instante absoluto. Usado no limite diário por número. */
export function startOfDayInTimezone(date: Date, timeZone = 'America/Sao_Paulo'): Date {
  const minutes = minutesOfDayInTimezone(date, timeZone);
  return new Date(
    date.getTime() - minutes * 60_000 - date.getUTCSeconds() * 1000 - date.getUTCMilliseconds()
  );
}

/** Número sem WhatsApp (código da Meta): reenviar não adianta. */
export const ERRO_SEM_WHATSAPP = 131026;
/** O cliente pediu para não receber mais mensagens. */
export const ERRO_OPT_OUT = 470;
/** Códigos que "Reenviar pendentes" nunca devolve para a fila. */
export const ERROS_SEM_REENVIO = [ERRO_SEM_WHATSAPP, ERRO_OPT_OUT];

const OPT_OUT_EXATAS = new Set([
  'sair',
  'parar',
  'pare',
  'stop',
  'cancelar',
  'descadastrar',
  'remover',
  'nao quero',
  'nao quero mais',
  'chega',
]);

const OPT_OUT_FRASES = [
  'nao quero receber',
  'nao quero mais receber',
  'nao me mande',
  'nao me envie',
  'para de mandar',
  'pare de mandar',
  'parem de mandar',
  'para de me mandar',
  'pare de me mandar',
  'nao envie mais',
  'nao mande mais',
  'me tira da lista',
  'me tire da lista',
  'me remova',
  'descadastre',
];

/**
 * A resposta é um pedido para não receber mais mensagens?
 * Palavras curtas só contam sozinhas ("SAIR", "Parar."): "vou sair do trabalho às 10h" não é opt-out.
 */
export function isOptOutMessage(text: string): boolean {
  const normalized = (text || '')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!normalized) return false;
  if (OPT_OUT_EXATAS.has(normalized)) return true;
  return OPT_OUT_FRASES.some((frase) => normalized.includes(frase));
}

/** Intervalo entre duas mensagens do mesmo canal no ritmo escolhido (desconhecido = Normal). */
export function cadenceIntervalMs(cadence: CadenceType): number {
  return (CADENCE_CONFIG[cadence] || CADENCE_CONFIG.segura).intervaloMs;
}

export { decodeTextBuffer, neutralizeCsvFormula, parseDelimitedText, serializeRowsToCsv } from './csv.js';
