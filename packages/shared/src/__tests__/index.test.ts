import { describe, expect, it } from 'vitest';
import {
  autoMapColumns,
  CADENCE_CONFIG,
  calculateAutomationTimestamp,
  decodeTextBuffer,
  formatPhone,
  ERROS_SEM_REENVIO,
  interpolateMessage,
  isOptOutMessage,
  isWithinSendWindow,
  MESSAGE_STATUS_LABELS,
  MESSAGE_STATUSES,
  minutesOfDayInTimezone,
  normalizeColumnHeader,
  parseDelimitedText,
  parseSpreadsheetDate,
  cadenceIntervalMs,
  serializeRowsToCsv,
  startOfDayInTimezone,
  validateAndNormalizePhone,
} from '../index.js';

describe('@recado/shared', () => {
  describe('normalizeColumnHeader', () => {
    it('remove acentos, pontuação e normaliza espaços e caixa', () => {
      expect(normalizeColumnHeader('  Número_Sessão-Única. ')).toBe('numero sessao unica');
      expect(normalizeColumnHeader('Início')).toBe('inicio');
      expect(normalizeColumnHeader('Data_de-Início')).toBe('data de inicio');
    });
  });

  describe('autoMapColumns', () => {
    it('reconhece sinônimos em português para colunas da planilha', () => {
      const mapped = autoMapColumns([
        'Paciente',
        'WhatsApp',
        'Unidade',
        'Data de início',
        'Data de fim',
        'Serviço',
        'Obs',
        'Horário saída',
        'Coluna Ignorada',
      ]);

      expect(mapped).toEqual({
        nome: 'Paciente',
        telefone: 'WhatsApp',
        unidade: 'Unidade',
        inicio: 'Data de início',
        fim: 'Data de fim',
        servico: 'Serviço',
        observacao: 'Obs',
        horario: 'Horário saída',
      });
    });

    it('aceita os cabeçalhos genéricos de início e fim', () => {
      expect(autoMapColumns(['Nome', 'Telefone', 'inicio', 'fim'])).toEqual({
        nome: 'Nome',
        telefone: 'Telefone',
        inicio: 'inicio',
        fim: 'fim',
      });
      expect(autoMapColumns(['data_inicio', 'Data Término', 'Local'])).toEqual({
        inicio: 'data_inicio',
        fim: 'Data Término',
        unidade: 'Local',
      });
    });

    it('mantém compatibilidade com os cabeçalhos antigos (checkin, checkout, hotel, passeio, voo)', () => {
      expect(autoMapColumns(['Hóspede', 'Celular', 'Hotel', 'checkin', 'checkout'])).toEqual({
        nome: 'Hóspede',
        telefone: 'Celular',
        unidade: 'Hotel',
        inicio: 'checkin',
        fim: 'checkout',
      });
      expect(autoMapColumns(['Pousada', 'Check-in', 'Check-out'])).toEqual({
        unidade: 'Pousada',
        inicio: 'Check-in',
        fim: 'Check-out',
      });
      expect(autoMapColumns(['Passeio', 'Data passeio', 'Voo chegada'])).toEqual({
        servico: 'Passeio',
        data: 'Data passeio',
        observacao: 'Voo chegada',
      });
    });

    it('retorna apenas colunas reconhecidas quando faltam campos', () => {
      const mapped = autoMapColumns(['Cliente', 'Contato', 'Observações']);
      expect(mapped).toEqual({
        nome: 'Cliente',
        telefone: 'Contato',
      });
      expect(mapped.inicio).toBeUndefined();
    });
  });

  describe('validateAndNormalizePhone', () => {
    it('rejeita campo vazio ou número curto', () => {
      expect(validateAndNormalizePhone('')).toEqual({ numero: '', erro: 'Sem telefone' });
      expect(validateAndNormalizePhone('11 9998')).toEqual({
        numero: '119998',
        erro: 'Telefone incompleto',
      });
    });

    it('adiciona DDI 55 e dígito 9 em celulares brasileiros sem 9', () => {
      expect(validateAndNormalizePhone('(11) 90000-2100')).toEqual({ numero: '5511900002100' });
      expect(validateAndNormalizePhone('011 8884-2100')).toEqual({ numero: '5511988842100' });
    });

    it('emite aviso para telefone fixo brasileiro', () => {
      expect(validateAndNormalizePhone('11 3288-1234')).toEqual({
        numero: '551132881234',
        aviso: 'Parece telefone fixo: provavelmente sem WhatsApp',
      });
    });

    it('rejeita número brasileiro de 13 dígitos sem 9 após o DDD', () => {
      expect(validateAndNormalizePhone('55 11 88884-2100')).toEqual({
        numero: '5511888842100',
        erro: 'Celular deve começar com 9',
      });
    });

    it('emite aviso para DDI estrangeiro inclusive quando possui 11 dígitos com prefixo +', () => {
      expect(validateAndNormalizePhone('+351 912 345 678')).toEqual({
        numero: '351912345678',
        aviso: 'Número estrangeiro: confira o DDI',
      });
      expect(validateAndNormalizePhone('+1 305 555 0199')).toEqual({
        numero: '13055550199',
        aviso: 'Número estrangeiro: confira o DDI',
      });
      expect(validateAndNormalizePhone('351912345678')).toEqual({
        numero: '351912345678',
        aviso: 'Número estrangeiro: confira o DDI',
      });
    });

    it('rejeita número brasileiro com mais de 13 dígitos e remove múltiplos zeros à esquerda', () => {
      expect(validateAndNormalizePhone('551190000210099')).toEqual({
        numero: '551190000210099',
        erro: 'Telefone incompleto',
      });
      expect(validateAndNormalizePhone('00011900002100')).toEqual({
        numero: '5511900002100',
      });
      expect(validateAndNormalizePhone(undefined as unknown as string)).toEqual({
        numero: '',
        erro: 'Sem telefone',
      });
    });
  });

  describe('formatPhone', () => {
    it('formata celular, fixo, estrangeiro e string vazia', () => {
      expect(formatPhone('5511900002100')).toBe('(11) 90000-2100');
      expect(formatPhone('551132881234')).toBe('(11) 3288-1234');
      expect(formatPhone('13055550199')).toBe('+13055550199');
      expect(formatPhone('')).toBe('');
    });
  });

  describe('parseSpreadsheetDate', () => {
    it('interpreta DD/MM/YYYY, DD-MM-YY e YYYY-MM-DD', () => {
      const br = parseSpreadsheetDate('28/11/2026');
      expect(br?.getFullYear()).toBe(2026);
      expect(br?.getMonth()).toBe(10);
      expect(br?.getDate()).toBe(28);

      const brShort = parseSpreadsheetDate('03-12-26');
      expect(brShort?.getFullYear()).toBe(2026);
      expect(brShort?.getMonth()).toBe(11);
      expect(brShort?.getDate()).toBe(3);

      const iso = parseSpreadsheetDate('2026-12-05T10:00:00');
      expect(iso?.getFullYear()).toBe(2026);
      expect(iso?.getMonth()).toBe(11);
      expect(iso?.getDate()).toBe(5);
    });

    it('retorna null para entrada vazia, inválida ou data impossível (sem rollover)', () => {
      expect(parseSpreadsheetDate(null)).toBeNull();
      expect(parseSpreadsheetDate('')).toBeNull();
      expect(parseSpreadsheetDate('amanhã')).toBeNull();
      expect(parseSpreadsheetDate('31/02/2026')).toBeNull();
      expect(parseSpreadsheetDate('31/04/2026')).toBeNull();
      expect(parseSpreadsheetDate('2026-02-29')).toBeNull();
    });

    it('aceita 29/02 em ano bissexto válido', () => {
      const leap = parseSpreadsheetDate('29/02/2028');
      expect(leap?.getFullYear()).toBe(2028);
      expect(leap?.getMonth()).toBe(1);
      expect(leap?.getDate()).toBe(29);
    });
  });

  describe('calculateAutomationTimestamp', () => {
    it('calcula envio antes e depois da data informada com horário específico', () => {
      const beforeTs = calculateAutomationTimestamp('28/11/2026', 'antes', 2, '10:30');
      expect(beforeTs).not.toBeNull();
      const beforeDate = new Date(beforeTs!);
      expect(beforeDate.getFullYear()).toBe(2026);
      expect(beforeDate.getMonth()).toBe(10);
      expect(beforeDate.getDate()).toBe(26);
      expect(beforeDate.getHours()).toBe(10);
      expect(beforeDate.getMinutes()).toBe(30);

      const afterTs = calculateAutomationTimestamp('28/11/2026', 'depois', 3, '18:15');
      expect(afterTs).not.toBeNull();
      const afterDate = new Date(afterTs!);
      expect(afterDate.getFullYear()).toBe(2026);
      expect(afterDate.getMonth()).toBe(11);
      expect(afterDate.getDate()).toBe(1);
      expect(afterDate.getHours()).toBe(18);
      expect(afterDate.getMinutes()).toBe(15);
    });

    it('usa fallback 09:00 e retorna null se a data for inválida', () => {
      const fallbackTs = calculateAutomationTimestamp('28/11/2026', 'antes', 1, '');
      const fallbackDate = new Date(fallbackTs!);
      expect(fallbackDate.getHours()).toBe(9);
      expect(fallbackDate.getMinutes()).toBe(0);

      const malformedTimeTs = calculateAutomationTimestamp('28/11/2026', 'depois', -2, 'xx:yy');
      const malformedDate = new Date(malformedTimeTs!);
      expect(malformedDate.getDate()).toBe(30);
      expect(malformedDate.getHours()).toBe(9);
      expect(malformedDate.getMinutes()).toBe(0);

      expect(calculateAutomationTimestamp(undefined, 'antes', 1, '09:00')).toBeNull();
    });
  });

  describe('interpolateMessage', () => {
    it('substitui placeholders numerados e preserva ausentes ou vazios', () => {
      const result = interpolateMessage(
        'Olá {{1}}, bem-vindo ao {{2}}! {{1}}, seu guia é {{3}} e quarto {{4}}.',
        ['Mariana', 'Academia Modelo', '']
      );
      expect(result).toBe(
        'Olá Mariana, bem-vindo ao Academia Modelo! Mariana, seu guia é {{3}} e quarto {{4}}.'
      );
      expect(interpolateMessage('', ['Mariana'])).toBe('');
    });
  });

  describe('cadenceIntervalMs', () => {
    it('usa o intervalo fixo de cada ritmo e cai no Normal quando o ritmo é desconhecido', () => {
      expect(cadenceIntervalMs('rapida')).toBe(CADENCE_CONFIG.rapida.intervaloMs);
      expect(cadenceIntervalMs('segura')).toBe(10_000);
      expect(cadenceIntervalMs('conservadora')).toBe(30_000);
      expect(cadenceIntervalMs('desconhecida' as any)).toBe(CADENCE_CONFIG.segura.intervaloMs);
    });
  });

  describe('janela de envio', () => {
    it('converte o horário para o fuso de Brasília', () => {
      expect(minutesOfDayInTimezone(new Date('2026-11-27T15:00:00Z'), 'America/Sao_Paulo')).toBe(12 * 60);
      expect(minutesOfDayInTimezone(new Date('2026-11-27T02:30:00Z'), 'America/Sao_Paulo')).toBe(23 * 60 + 30);
    });

    it('aceita envio só dentro da janela (fim exclusivo)', () => {
      const w = { inicio: '08:00', fim: '20:00' };
      expect(isWithinSendWindow(new Date('2026-11-27T11:00:00Z'), w)).toBe(true); // 08:00 BRT
      expect(isWithinSendWindow(new Date('2026-11-27T10:59:00Z'), w)).toBe(false); // 07:59
      expect(isWithinSendWindow(new Date('2026-11-27T23:00:00Z'), w)).toBe(false); // 20:00
      expect(isWithinSendWindow(new Date('2026-11-27T22:59:00Z'), w)).toBe(true); // 19:59
    });

    it('suporta janela que cruza a meia-noite, janela nula e início igual ao fim', () => {
      const noturna = { inicio: '22:00', fim: '06:00' };
      expect(isWithinSendWindow(new Date('2026-11-28T02:00:00Z'), noturna)).toBe(true); // 23:00
      expect(isWithinSendWindow(new Date('2026-11-28T08:00:00Z'), noturna)).toBe(true); // 05:00
      expect(isWithinSendWindow(new Date('2026-11-27T15:00:00Z'), noturna)).toBe(false); // 12:00
      expect(isWithinSendWindow(new Date(), null)).toBe(true);
      expect(isWithinSendWindow(new Date(), { inicio: '09:00', fim: '09:00' })).toBe(true);
      expect(isWithinSendWindow(new Date('2026-11-27T04:00:00Z'), { inicio: 'xx:yy', fim: '02:00' })).toBe(true);
    });

    it('tem rótulo para todos os estados de mensagem, inclusive enviando e incerto', () => {
      for (const st of MESSAGE_STATUSES) expect(MESSAGE_STATUS_LABELS[st]).toBeTruthy();
      expect(MESSAGE_STATUS_LABELS.incerto).toBe('Verificar');
    });
  });

  describe('opt-out e limite diário', () => {
    it('reconhece pedido de saída sem confundir com frases comuns', () => {
      for (const txt of ['SAIR', 'Parar.', ' stop ', 'Não quero receber mais', 'por favor me tira da lista', 'PARE DE MANDAR mensagem']) {
        expect(isOptOutMessage(txt)).toBe(true);
      }
      for (const txt of ['Vou sair do trabalho às 10h', 'Pode parar na recepção?', 'ok', '', 'Confirmado!']) {
        expect(isOptOutMessage(txt)).toBe(false);
      }
    });

    it('calcula a meia-noite no fuso de Brasília', () => {
      // 02:30 UTC de 28/11 = 23:30 de 27/11 em Brasília -> início do dia 27/11 03:00 UTC
      expect(startOfDayInTimezone(new Date('2026-11-28T02:30:45.123Z')).toISOString()).toBe(
        '2026-11-27T03:00:00.000Z'
      );
      expect(startOfDayInTimezone(new Date('2026-11-27T15:00:00Z'), 'UTC').toISOString()).toBe(
        '2026-11-27T00:00:00.000Z'
      );
    });

    it('não reenvia sem WhatsApp (131026) nem opt-out (470)', () => {
      expect(ERROS_SEM_REENVIO).toEqual([131026, 470]);
    });
  });

  describe('utilitários CSV', () => {
    it('detecta o separador (; , ou tab), entende aspas escapadas e quebras CRLF', () => {
      expect(parseDelimitedText('\uFEFFNome;Telefone\r\n"Ana; ""Ju""";5511900000001\r\n\r\n;\n')).toEqual([
        ['Nome', 'Telefone'],
        ['Ana; "Ju"', '5511900000001'],
      ]);
      expect(parseDelimitedText('Nome,Telefone\nBruno,5511900000002')).toEqual([
        ['Nome', 'Telefone'],
        ['Bruno', '5511900000002'],
      ]);
      expect(parseDelimitedText('Nome\tWhatsApp\tUnidade\nAna\t5511900000003\tAcademia Modelo\n')).toEqual([
        ['Nome', 'WhatsApp', 'Unidade'],
        ['Ana', '5511900000003', 'Academia Modelo'],
      ]);
      expect(parseDelimitedText('')).toEqual([]);
    });

    it('decodifica UTF-8 e cai para Windows-1252 quando o arquivo não é UTF-8', () => {
      expect(decodeTextBuffer(new TextEncoder().encode('\uFEFFJoão'))).toBe('João');
      expect(decodeTextBuffer(new Uint8Array([0x4a, 0x6f, 0xe3, 0x6f]))).toBe('João');
    });

    it('serializa CSV com BOM, escape de ; e aspas, e neutraliza fórmulas', () => {
      const csv = serializeRowsToCsv(['nome', 'obs'], [{ nome: 'Marcos; "JR"', obs: '=SOMA(A1)' }]);
      expect(csv.startsWith('\uFEFFnome;obs\r\n')).toBe(true);
      expect(csv).toContain('"Marcos; ""JR"""');
      expect(csv).toContain("'=SOMA(A1)");
      const csvUndef = serializeRowsToCsv(['nome', 'extra'], [{ nome: 'Ana' }]);
      expect(csvUndef).toBe('\uFEFFnome;extra\r\nAna;\r\n');
    });
  });
});
