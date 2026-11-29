import type { MessageStatus } from '@recado/shared';

export type StatusCounts = Record<MessageStatus, number> & { total: number };

/** Contadores vindos da API -> funil acumulado (quem foi lido também foi entregue e enviado). */
export function computeCampaignStats(c: { stats: Partial<StatusCounts> }) {
  const s = c.stats ?? {};
  const counts = {
    total: s.total ?? 0,
    na_fila: s.na_fila ?? 0,
    enviando: s.enviando ?? 0,
    enviado: s.enviado ?? 0,
    entregue: s.entregue ?? 0,
    lido: s.lido ?? 0,
    respondido: s.respondido ?? 0,
    falhou: s.falhou ?? 0,
    incerto: s.incerto ?? 0,
    cancelado: s.cancelado ?? 0,
  };
  const lidos = counts.lido + counts.respondido;
  const entregues = counts.entregue + lidos;
  const enviados = counts.enviado + entregues;
  /** Ainda vai mudar sem ninguém mexer. */
  const pendentes = counts.na_fila + counts.enviando;
  return { ...counts, enviados, entregues, lidos, pendentes };
}

export function percent(part: number, total: number): number {
  return total ? Math.round((part / total) * 100) : 0;
}

const dateTimeFormatter = new Intl.DateTimeFormat('pt-BR', {
  day: '2-digit',
  month: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
});

export function formatDateTime(ts: number): string {
  return dateTimeFormatter.format(new Date(ts));
}
