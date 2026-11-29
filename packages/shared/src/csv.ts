/** Utilitários de CSV/TSV usados na importação de listas e na exportação de relatórios. */

/** Decodifica bytes UTF-8 com fallback automático para Windows-1252 e remove BOM. */
export function decodeTextBuffer(bytes: Uint8Array): string {
  let text = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
  if (text.includes('\uFFFD')) {
    text = new TextDecoder('windows-1252').decode(bytes);
  }
  return text.replace(/^\uFEFF/, '');
}

/** Faz parse de texto CSV/TSV detectando automaticamente `;`, `,` ou `\t` e aspas escapadas. */
export function parseDelimitedText(rawText: string): string[][] {
  const text = rawText.replace(/^\uFEFF/, '');
  const firstLine = text.split(/\r?\n/, 1)[0];
  const tabs = (firstLine.match(/\t/g) ?? []).length;
  const semicolons = (firstLine.match(/;/g) ?? []).length;
  const commas = (firstLine.match(/,/g) ?? []).length;

  let sep = ';';
  if (tabs > semicolons && tabs > commas) {
    sep = '\t';
  } else if (commas > semicolons) {
    sep = ',';
  }

  const rows: string[][] = [];
  let cell = '';
  let row: string[] = [];
  let inQuotes = false;

  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === sep) {
      row.push(cell);
      cell = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = '';
    } else {
      cell += ch;
    }
  }

  if (cell || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }

  return rows.filter((r) => r.some((c) => c.trim() !== ''));
}

/**
 * Célula que começa com = + - @ (ou tab/enter) vira fórmula no Excel/Sheets ("CSV injection").
 * Um apóstrofo na frente faz a planilha tratar como texto.
 */
export function neutralizeCsvFormula(value: string): string {
  return /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
}

/** Gera conteúdo CSV UTF-8 com BOM (compatível com Excel pt-BR, separado por `;`). */
export function serializeRowsToCsv(
  colunas: string[],
  linhas: Array<Record<string, string>>
): string {
  const escapeCell = (val?: string) => {
    const clean = neutralizeCsvFormula((val ?? '').replace(/\r?\n/g, ' ').trim());
    if (/[;"\n\r]/.test(clean)) {
      return `"${clean.replace(/"/g, '""')}"`;
    }
    return clean;
  };

  const header = colunas.map(escapeCell).join(';');
  const body = linhas.map((row) => colunas.map((col) => escapeCell(row[col])).join(';'));
  return '\uFEFF' + [header, ...body].join('\r\n') + '\r\n';
}
