import * as XLSX from 'xlsx';
import {
  decodeTextBuffer,
  formatPhone,
  parseDelimitedText,
  serializeRowsToCsv,
  SPREADSHEET_COLUMNS,
  validateAndNormalizePhone,
} from '@recado/shared';
import { API_URL } from '@/lib/api';

const MAX_LOCAL_SHEET_ROWS = 10_005;

export interface ParsedSheet {
  arquivo: string;
  colunas: string[];
  linhas: Array<Record<string, string>>;
}

export interface ValidatedRow {
  idx: number;
  valores: Record<string, string>;
  telefone: string;
  erros: string[];
  avisos: string[];
  removido: boolean;
}

class UploadValidationError extends Error {}

export async function parseSpreadsheetFile(file: File): Promise<ParsedSheet> {
  // No navegador, processa primeiro pelo endpoint Node.js em worker_thread (POST /api/uploads/parse)
  if (typeof window !== 'undefined') {
    try {
      const form = new FormData();
      form.append('file', file);
      const res = await fetch(`${API_URL}/uploads/parse`, {
        method: 'POST',
        credentials: 'include',
        headers: {
          'X-Requested-With': 'recado',
        },
        body: form,
      });
      if (res.ok) {
        const data = await res.json();
        if (data?.colunas && data?.linhas) {
          return {
            arquivo: data.arquivo || file.name,
            colunas: data.colunas,
            linhas: data.linhas,
          };
        }
      } else if (res.status === 400) {
        const errData = await res.json().catch(() => ({}));
        if (errData?.error) throw new UploadValidationError(errData.error);
      }
    } catch (err: any) {
      if (err instanceof UploadValidationError) {
        throw new Error(err.message);
      }
      // Fallback para parse local caso haja indisponibilidade momentânea da rede
    }
  }

  let matrix: string[][];
  const isTextFile =
    /\.(csv|txt)$/i.test(file.name) ||
    file.type === 'text/csv' ||
    file.type === 'text/plain';

  if (isTextFile) {
    const bytes = new Uint8Array(await file.arrayBuffer());
    const text = decodeTextBuffer(bytes);
    matrix = parseDelimitedText(text);
  } else {
    const wb = XLSX.read(await file.arrayBuffer(), {
      type: 'array',
      cellDates: true,
      sheetRows: MAX_LOCAL_SHEET_ROWS,
    });
    const firstSheet = wb.Sheets[wb.SheetNames[0]];
    const raw = XLSX.utils.sheet_to_json<any[]>(firstSheet, {
      header: 1,
      raw: false,
      defval: '',
      dateNF: 'dd/mm/yyyy',
    });
    matrix = raw
      .map((row) => row.map(String))
      .filter((row) => row.some((c) => c.trim() !== ''));
  }

  if (matrix.length < 2) {
    throw new Error('A planilha precisa ter uma linha de cabeçalho e pelo menos um cliente.');
  }

  const colunas = matrix[0].map((col, idx) => col.trim() || `Coluna ${idx + 1}`);
  const linhas = matrix.slice(1).map((row) =>
    Object.fromEntries(colunas.map((colName, idx) => [colName, (row[idx] ?? '').trim()]))
  );

  return {
    arquivo: file.name,
    colunas,
    linhas,
  };
}

export function validateSpreadsheetRows(
  sheet: ParsedSheet,
  columnMap: Record<string, string | undefined>,
  edits: Record<number, Record<string, string>>,
  removedSet: Set<number>
): ValidatedRow[] {
  const seenPhones = new Map<string, number>();

  return sheet.linhas.map((rawRow, i) => {
    const idx = i + 1;
    const valores: Record<string, string> = {};

    for (const colDef of SPREADSHEET_COLUMNS) {
      const mappedCol = columnMap[colDef.chave];
      valores[colDef.chave] =
        edits[idx]?.[colDef.chave] ?? (mappedCol ? rawRow[mappedCol] ?? '' : '');
    }

    const erros: string[] = [];
    const avisos: string[] = [];

    if (!valores.nome || !valores.nome.trim()) {
      erros.push('Sem nome');
    }

    const phoneRes = validateAndNormalizePhone(valores.telefone);
    if (phoneRes.erro) erros.push(phoneRes.erro);
    if (phoneRes.aviso) avisos.push(phoneRes.aviso);

    const removido = removedSet.has(idx);
    if (!phoneRes.erro && !removido) {
      const dupLine = seenPhones.get(phoneRes.numero);
      if (dupLine) {
        erros.push(`Mesmo telefone da linha ${dupLine}`);
      } else {
        seenPhones.set(phoneRes.numero, idx);
      }
    }

    return {
      idx,
      valores,
      telefone: phoneRes.numero,
      erros,
      avisos,
      removido,
    };
  });
}

/** Gera string CSV (UTF-8 com BOM, `;`) a partir das linhas ativas e validadas na conferência. */
export function buildCsvFromValidatedRows(
  validatedRows: ValidatedRow[],
  columnMap: Record<string, string | undefined>
): string {
  const activeCols = SPREADSHEET_COLUMNS.filter(
    (c) => c.obrigatorio || Boolean(columnMap[c.chave])
  ).map((c) => c.chave);

  const rows = validatedRows
    .filter((r) => !r.removido)
    .map((r) => {
      const record: Record<string, string> = {};
      for (const key of activeCols) {
        if (key === 'telefone' && r.telefone) {
          record[key] = formatPhone(r.telefone);
        } else {
          record[key] = r.valores[key] ?? '';
        }
      }
      return record;
    });

  return serializeRowsToCsv(activeCols, rows);
}

/** Baixa no navegador o CSV conferido. */
export function downloadValidatedRowsAsCsv(
  originalFilename: string,
  validatedRows: ValidatedRow[],
  columnMap: Record<string, string | undefined>,
  filterSuffix?: string
): void {
  const csvContent = buildCsvFromValidatedRows(validatedRows, columnMap);
  const baseName = originalFilename
    .replace(/\.(txt|csv|xlsx?|ods)$/i, '')
    .trim()
    .replace(/\s+/g, '-');
  const suffix = filterSuffix && filterSuffix !== 'todos' ? `-${filterSuffix}` : '';
  const downloadName = `${baseName || 'clientes'}${suffix}.csv`;

  const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = downloadName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
