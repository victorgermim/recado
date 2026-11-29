import { Worker } from 'node:worker_threads';
import { FastifyInstance } from 'fastify';
import {
  autoMapColumns,
  decodeTextBuffer,
  formatPhone,
  MESSAGE_STATUS_LABELS,
  MessageStatus,
  neutralizeCsvFormula,
  parseDelimitedText,
  validateAndNormalizePhone,
} from '@recado/shared';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { MAX_IMPORT_ROWS } from '../services/import.service.js';

const uploadLimiter = createRateLimiter({ scope: 'upload-parse', max: 30, windowMs: 60_000 });
const MAX_SHEET_ROWS = MAX_IMPORT_ROWS + 5;
const XLSX_PARSE_TIMEOUT_MS = 15_000;
const XLSX_WORKER_HEAP_MB = 256;

const XLSX_WORKER_SCRIPT = `
const { parentPort, workerData } = require('node:worker_threads');
const XLSX = require('xlsx');
const wb = XLSX.read(workerData.buffer, {
  type: 'buffer',
  cellDates: true,
  sheetRows: workerData.maxRows,
});
const sheet = wb.Sheets[wb.SheetNames[0]];
const raw = XLSX.utils.sheet_to_json(sheet, {
  header: 1,
  raw: false,
  defval: '',
  dateNF: 'dd/mm/yyyy',
});
parentPort.postMessage(raw);
`;

/**
 * Executa o parse binário de .xlsx/.xls fora da thread principal da API e limita o número de
 * linhas lidas (defesa contra Zip Bomb e bloqueio do event loop).
 */
export function parseWorkbookInWorker(
  buffer: Buffer,
  maxRows = MAX_SHEET_ROWS,
  timeoutMs = XLSX_PARSE_TIMEOUT_MS
): Promise<unknown[][]> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(XLSX_WORKER_SCRIPT, {
      eval: true,
      workerData: { buffer, maxRows },
      // Planilha descompactada que passa disso derruba só o worker, nunca a API.
      resourceLimits: { maxOldGenerationSizeMb: XLSX_WORKER_HEAP_MB },
    });
    let settled = false;
    const finish = <T>(settle: (value: T) => void, value: T) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      settle(value);
    };
    const timer = setTimeout(() => {
      void worker.terminate();
      finish(reject, new Error('Tempo limite excedido ao processar a planilha.'));
    }, timeoutMs);
    worker.once('message', (rows: unknown[][]) => finish(resolve, rows));
    worker.once('error', (err) => finish(reject, err));
    // Saiu sem responder (ex.: memória esgotada): não deixa a requisição pendurada.
    worker.once('exit', (code) => finish(reject, new Error(`Leitura da planilha interrompida (código ${code}).`)));
  });
}

const reportDateFormatters = new Map<string, Intl.DateTimeFormat>();

function getReportDateFormatter(timeZone: string): Intl.DateTimeFormat {
  let fmt = reportDateFormatters.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat('pt-BR', {
      timeZone,
      day: '2-digit',
      month: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
    });
    reportDateFormatters.set(timeZone, fmt);
  }
  return fmt;
}

const TIPO_CSV_LABELS: Record<string, string> = {
  boas_vindas: 'Boas-vindas',
  volte_sempre: 'Volte sempre',
  individual: 'Individual',
  unico: 'Único',
};

function summarizeRows(
  linhas: Array<Record<string, string>>,
  mapeamento: Record<string, string | undefined>
) {
  let validos = 0;
  let erros = 0;
  for (const linha of linhas) {
    const nome = mapeamento.nome ? linha[mapeamento.nome] : '';
    const tel = mapeamento.telefone ? linha[mapeamento.telefone] : '';
    const phoneRes = validateAndNormalizePhone(tel || '');
    if (nome?.trim() && !phoneRes.erro) validos++;
    else erros++;
  }
  return { total: linhas.length, validos, erros };
}

export async function uploadsRoutes(app: FastifyInstance) {
  app.post(
    '/api/uploads/parse',
    { preHandler: [requireAuth, uploadLimiter] },
    async (request, reply) => {
      const file = await request.file();
      if (!file) {
        return reply.status(400).send({ error: 'Envie um arquivo .xlsx, .xls, .csv ou .txt.' });
      }

      const buffer = await file.toBuffer();
      const filename = file.filename || 'planilha.csv';
      let matrix: string[][];

      const isTextFile =
        /\.(csv|txt)$/i.test(filename) ||
        file.mimetype === 'text/csv' ||
        file.mimetype === 'text/plain';

      try {
        if (isTextFile) {
          matrix = parseDelimitedText(decodeTextBuffer(buffer));
        } else {
          const raw = await parseWorkbookInWorker(buffer);
          matrix = raw
            .map((r) => r.map(String))
            .filter((r) => r.some((c) => c.trim() !== ''));
        }
      } catch {
        return reply.status(400).send({ error: 'Não foi possível ler o arquivo enviado.' });
      }

      if (matrix.length < 2) {
        return reply.status(400).send({
          error: 'A planilha precisa ter uma linha de cabeçalho e pelo menos um cliente.',
        });
      }

      const colunas = matrix[0].map((col, idx) => col.trim() || `Coluna ${idx + 1}`);
      const linhas = matrix.slice(1).map((row) =>
        Object.fromEntries(colunas.map((colName, idx) => [colName, (row[idx] ?? '').trim()]))
      );

      const mapeamento = autoMapColumns(colunas);

      return {
        arquivo: filename,
        colunas,
        mapeamento,
        linhas,
        resumo: summarizeRows(linhas, mapeamento),
      };
    }
  );

  app.get('/api/campaigns/:id/report.csv', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const campaign = await prisma.campaign.findUnique({
      where: { id },
      include: { mensagens: { orderBy: { id: 'asc' } } },
    });

    if (!campaign) {
      return reply.status(404).send({ error: 'Envio não encontrado.' });
    }

    const fmt = getReportDateFormatter(env.sendTimezone);

    const rows = [
      [
        'cliente',
        'whatsapp',
        'tipo',
        'checkin',
        'checkout',
        'agendado_para',
        'situacao',
        'observacao',
        'resposta',
      ],
    ];

    for (const m of campaign.mensagens) {
      rows.push([
        m.nome,
        formatPhone(m.telefone),
        TIPO_CSV_LABELS[m.tipo ?? ''] ?? 'Único',
        m.checkin ?? '',
        m.checkout ?? '',
        m.agendadaPara ? fmt.format(m.agendadaPara) : '',
        MESSAGE_STATUS_LABELS[m.status as MessageStatus] ?? m.status,
        m.status === 'falhou' ? m.erroMotivo ?? '' : '',
        m.resposta ?? '',
      ]);
    }

    const csvContent =
      '\uFEFF' +
      rows
        .map((r) => r.map((v) => `"${neutralizeCsvFormula(String(v)).replace(/"/g, '""')}"`).join(';'))
        .join('\r\n');

    const safeName = campaign.nome.replace(/\W+/g, '-').toLowerCase();
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${safeName}-relatorio.csv"`)
      .send(csvContent);
  });
}
