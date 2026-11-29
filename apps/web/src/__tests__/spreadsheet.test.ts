import { afterEach, describe, expect, it, vi } from 'vitest';
import * as XLSX from 'xlsx';
import {
  buildCsvFromValidatedRows,
  downloadValidatedRowsAsCsv,
  ParsedSheet,
  parseSpreadsheetFile,
  validateSpreadsheetRows,
} from '../lib/spreadsheet';

describe('web/lib/spreadsheet', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  describe('validateSpreadsheetRows', () => {
    const sheet: ParsedSheet = {
      arquivo: 'teste.csv',
      colunas: ['Cliente', 'WhatsApp', 'Unidade'],
      linhas: [
        { Cliente: 'Mariana Costa', WhatsApp: '(11) 90000-2100', Unidade: 'Clínica Exemplo' },
        { Cliente: '', WhatsApp: '11 90000-2100', Unidade: 'Academia Modelo' },
        { Cliente: 'Carlos Fixo', WhatsApp: '73 3288-1234', Unidade: 'Academia Modelo' },
        { Cliente: 'Ana Curto', WhatsApp: '12345', Unidade: '' },
      ],
    };
    const columnMap = { nome: 'Cliente', telefone: 'WhatsApp', unidade: 'Unidade' };

    it('detecta nome ausente, duplicidade de telefone, número inválido e aviso de fixo', () => {
      const rows = validateSpreadsheetRows(sheet, columnMap, {}, new Set());

      expect(rows[0].erros).toEqual([]);
      expect(rows[0].telefone).toBe('5511900002100');

      expect(rows[1].erros).toEqual(['Sem nome', 'Mesmo telefone da linha 1']);

      expect(rows[2].erros).toEqual([]);
      expect(rows[2].avisos).toEqual(['Parece telefone fixo: provavelmente sem WhatsApp']);

      expect(rows[3].erros).toEqual(['Telefone incompleto']);
    });

    it('aplica edições inline e ignora linhas removidas na checagem de duplicidade', () => {
      const edits = {
        2: { nome: 'Mariana Editada', telefone: '(11) 99911-2233' },
      };
      const rows = validateSpreadsheetRows(sheet, columnMap, edits, new Set([4]));

      expect(rows[1].erros).toEqual([]);
      expect(rows[1].valores.nome).toBe('Mariana Editada');
      expect(rows[1].telefone).toBe('5511999112233');
      expect(rows[3].removido).toBe(true);
    });

    it('lida com mapeamento vazio (colunas ausentes)', () => {
      const rows = validateSpreadsheetRows(sheet, {}, {}, new Set());
      expect(rows[0].erros).toEqual(['Sem nome', 'Sem telefone']);
    });
  });

  describe('parseSpreadsheetFile', () => {
    it('faz parse de CSV separado por ponto e vírgula com BOM UTF-8 e sem quebra final', async () => {
      const csv = '\uFEFFNome;WhatsApp;;Início\r\nJoão Silva;11999887766;extra;28/11/2026';
      const file = new File([csv], 'lista.csv', { type: 'text/csv' });

      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.arquivo).toBe('lista.csv');
      expect(parsed.colunas).toEqual(['Nome', 'WhatsApp', 'Coluna 3', 'Início']);
      expect(parsed.linhas).toEqual([
        {
          Nome: 'João Silva',
          WhatsApp: '11999887766',
          'Coluna 3': 'extra',
          'Início': '28/11/2026',
        },
      ]);
    });

    it('faz parse de CSV separado por vírgula com aspas escapadas', async () => {
      const csv = 'Nome,Unidade,WhatsApp\n"Maria ""Duda""","Studio Sol, Mar",11988887777\n';
      const file = new File([csv], 'virgula.csv', { type: 'text/csv' });

      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.linhas).toEqual([
        {
          Nome: 'Maria "Duda"',
          Unidade: 'Studio Sol, Mar',
          WhatsApp: '11988887777',
        },
      ]);
    });

    it('faz fallback para windows-1252 quando CSV possui bytes não-UTF8', async () => {
      // "Nome;Local\nJoão;Estação" em latin1/windows-1252 (ã = 0xE3, ç = 0xE7)
      const bytes = new Uint8Array([
        0x4e, 0x6f, 0x6d, 0x65, 0x3b, 0x4c, 0x6f, 0x63, 0x61, 0x6c, 0x0a,
        0x4a, 0x6f, 0xe3, 0x6f, 0x3b, 0x45, 0x73, 0x74, 0x61, 0xe7, 0xe3, 0x6f,
      ]);
      const file = new File([bytes], 'latin1.csv', { type: 'text/csv' });

      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.linhas).toEqual([{ Nome: 'João', Local: 'Estação' }]);
    });

    it('faz parse local de arquivo .xlsx binário', async () => {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([
        ['Cliente', 'WhatsApp', 'Unidade'],
        ['Helena XLSX', '(11) 90000-0114', 'Academia Modelo'],
        ['', '', ''],
      ]);
      XLSX.utils.book_append_sheet(wb, ws, 'Lista');
      const buf = XLSX.write(wb, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;
      const file = new File([buf], 'grupo.xlsx', {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });

      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.arquivo).toBe('grupo.xlsx');
      expect(parsed.colunas).toEqual(['Cliente', 'WhatsApp', 'Unidade']);
      expect(parsed.linhas).toEqual([
        { Cliente: 'Helena XLSX', WhatsApp: '(11) 90000-0114', Unidade: 'Academia Modelo' },
      ]);
    });

    it('usa endpoint /uploads/parse no navegador com cookie, propaga 400 e faz fallback local em falha de rede', async () => {
      vi.stubGlobal('window', {});

      // 1. Sucesso via API
      const fetchOk = vi.fn().mockResolvedValue(
        new Response(
          JSON.stringify({
            arquivo: 'api-retorno.csv',
            colunas: ['Nome', 'WhatsApp'],
            linhas: [{ Nome: 'Via API', WhatsApp: '11999887766' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } }
        )
      );
      vi.stubGlobal('fetch', fetchOk);

      const file = new File(['Nome;WhatsApp\nLocal;11999000000\n'], 'api.csv', {
        type: 'text/csv',
      });
      const parsedApi = await parseSpreadsheetFile(file);
      expect(parsedApi.arquivo).toBe('api-retorno.csv');
      expect(parsedApi.linhas[0].Nome).toBe('Via API');
      expect(fetchOk.mock.calls[0][1]).toMatchObject({
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'recado' },
      });

      // 2. Erro 400 da API propagado
      vi.stubGlobal(
        'fetch',
        vi.fn().mockResolvedValue(
          new Response(
            JSON.stringify({
              error: 'A planilha precisa ter uma linha de cabeçalho e pelo menos um cliente.',
            }),
            { status: 400, headers: { 'Content-Type': 'application/json' } }
          )
        )
      );
      await expect(parseSpreadsheetFile(file)).rejects.toThrow(
        'A planilha precisa ter uma linha de cabeçalho e pelo menos um cliente.'
      );

      // 3. Erro de rede -> fallback local
      vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network error')));
      const parsedFallback = await parseSpreadsheetFile(file);
      expect(parsedFallback.linhas[0].Nome).toBe('Local');
    });

    it('rejeita planilha sem linhas de clientes', async () => {
      const csv = 'Nome;WhatsApp\n';
      const file = new File([csv], 'vazio.csv', { type: 'text/csv' });

      await expect(parseSpreadsheetFile(file)).rejects.toThrow(
        'A planilha precisa ter uma linha de cabeçalho e pelo menos um cliente.'
      );
    });

    it('converte lista .txt (tabulação) localmente e gera CSV conferido para download', async () => {
      const tsv = ['Nome', 'Telefone', 'Unidade', 'Início', 'Fim'].join('\t') + '\r\n' +
        ['ana exemplo', '+55 11 90000-0001', 'Clínica Exemplo', '26/11/2026', '30/11/2026'].join('\t');
      const file = new File([tsv], '26.11.2026 lista.txt', { type: 'text/plain' });
      const parsed = await parseSpreadsheetFile(file);
      expect(parsed.linhas).toHaveLength(1);

      const colMap = {
        nome: 'Nome',
        telefone: 'Telefone',
        unidade: 'Unidade',
        inicio: 'Início',
        fim: 'Fim',
      };
      const validated = validateSpreadsheetRows(parsed, colMap, {}, new Set());
      const csvOut = buildCsvFromValidatedRows(validated, colMap);
      expect(csvOut).toContain('nome;telefone;unidade;inicio;fim');
      expect(csvOut).toContain('ana exemplo;(11) 90000-0001;Clínica Exemplo;26/11/2026;30/11/2026');

      // Download no navegador (com sufixo, 'todos' e nome vazio)
      vi.useFakeTimers();
      const clickSpy = vi.fn();
      const revokeSpy = vi.fn();
      const createdAnchor: Record<string, any> = { click: clickSpy };
      vi.stubGlobal('document', { createElement: () => createdAnchor });
      URL.createObjectURL = vi.fn(() => 'blob:mock-csv');
      URL.revokeObjectURL = revokeSpy;

      downloadValidatedRowsAsCsv('26.11.2026 lista.txt', validated, colMap, 'validos');
      expect(createdAnchor.download).toBe('26.11.2026-lista-validos.csv');
      expect(clickSpy).toHaveBeenCalledOnce();
      vi.runAllTimers();
      expect(revokeSpy).toHaveBeenCalledWith('blob:mock-csv');

      // Linha removida e telefone inválido + nome de arquivo vazio e filtro 'todos'
      const mixedValidated = validateSpreadsheetRows(
        {
          arquivo: '.txt',
          colunas: ['nome', 'telefone'],
          linhas: [
            { nome: 'Invalido', telefone: '' },
            { nome: 'Removido', telefone: '11900001122' },
          ],
        },
        { nome: 'nome', telefone: 'ColunaInexistente', unidade: 'OutraInexistente' },
        { 1: { telefone: undefined as any } },
        new Set([2])
      );
      mixedValidated[0].valores = {} as any;
      downloadValidatedRowsAsCsv('.txt', mixedValidated, { nome: 'nome', telefone: 'telefone', unidade: 'unidade' }, 'todos');
      expect(createdAnchor.download).toBe('clientes.csv');
      vi.runAllTimers();
      vi.useRealTimers();
      vi.unstubAllGlobals();
    });

    it('faz fallback local quando API responde 200 incompleto, 500 ou 400 sem JSON válido e trata linha curta', async () => {
      vi.stubGlobal('window', {});
      vi.stubGlobal('localStorage', {
        getItem: () => 'jwt-valido',
        setItem: vi.fn(),
        removeItem: vi.fn(),
      });

      const file = new File(['Nome;WhatsApp;Extra\nAna;11999000000\n'], 'curta.csv', {
        type: 'text/csv',
      });

      // 1. 200 sem colunas/linhas e sem nome de arquivo
      vi.stubGlobal(
        'fetch',
        vi
          .fn()
          .mockResolvedValueOnce(new Response(JSON.stringify({}), { status: 200 }))
          .mockResolvedValueOnce({
            ok: false,
            status: 400,
            json: () => Promise.reject(new Error('bad json')),
          })
          .mockResolvedValueOnce(new Response('erro interno', { status: 500 }))
          .mockResolvedValueOnce(
            new Response(
              JSON.stringify({ arquivo: '', colunas: ['Nome'], linhas: [{ Nome: 'Ok' }] }),
              { status: 200 }
            )
          )
      );

      const p1 = await parseSpreadsheetFile(file);
      expect(p1.linhas[0]).toEqual({ Nome: 'Ana', WhatsApp: '11999000000', Extra: '' });

      const p2 = await parseSpreadsheetFile(file);
      expect(p2.linhas[0].Nome).toBe('Ana');

      const p3 = await parseSpreadsheetFile(file);
      expect(p3.linhas[0].Nome).toBe('Ana');

      const p4 = await parseSpreadsheetFile(file);
      expect(p4.arquivo).toBe('curta.csv');
    });
  });
});
