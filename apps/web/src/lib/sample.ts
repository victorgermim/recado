/** Datas dd/mm/aaaa da lista de exemplo. */
const BR_DATE = /\b(\d{2})\/(\d{2})\/(\d{4})\b/g;
const DAY_MS = 24 * 60 * 60 * 1000;

const pad = (n: number) => String(n).padStart(2, '0');
const toUtc = (dd: string, mm: string, yyyy: string) => Date.UTC(Number(yyyy), Number(mm) - 1, Number(dd));
const formatBr = (ms: number) => {
  const d = new Date(ms);
  return `${pad(d.getUTCDate())}/${pad(d.getUTCMonth() + 1)}/${d.getUTCFullYear()}`;
};

/**
 * Lista de exemplo sempre no futuro: desloca todas as datas pelo mesmo número de dias para que o
 * primeiro check-in caia `diasAFrente` dias depois de hoje, mantendo a distância entre as datas de
 * cada cliente. Sem isso, a lista (e os testes que a usam) "vencia" depois das datas fixas.
 */
export function shiftSampleDates(
  csv: string,
  hoje: Date,
  diasAFrente = 3
): { texto: string; inicio: number; fim: number } {
  const datas = [...csv.matchAll(BR_DATE)].map((m) => toUtc(m[1], m[2], m[3]));
  const alvo = Date.UTC(hoje.getFullYear(), hoje.getMonth(), hoje.getDate() + diasAFrente);
  if (datas.length === 0) return { texto: csv, inicio: alvo, fim: alvo };
  const delta = Math.round((alvo - Math.min(...datas)) / DAY_MS) * DAY_MS;
  const texto = csv.replace(BR_DATE, (_m, dd: string, mm: string, yyyy: string) =>
    formatBr(toUtc(dd, mm, yyyy) + delta)
  );
  return { texto, inicio: alvo, fim: Math.max(...datas) + delta };
}

/** Nome do arquivo com o período: clientes-01-12-a-07-12.csv */
export function sampleFileName(inicio: number, fim: number): string {
  const dm = (ms: number) => formatBr(ms).slice(0, 5).replace('/', '-');
  return `clientes-${dm(inicio)}-a-${dm(fim)}.csv`;
}
