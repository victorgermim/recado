import { describe, expect, it } from 'vitest';
import {
  automationTimestampInZone,
  buildDuplicateKey,
  buildTemplateVariables,
  duplicateKeyHasDates,
  parseDateParts,
  todayIsoInTimezone,
  toIsoDate,
  zonedTimeToUtc,
} from '../index.js';

const SP = 'America/Sao_Paulo';

describe('agendamento no fuso da operação', () => {
  it('lê só dia, mês e ano da planilha', () => {
    expect(parseDateParts('29/11/2026')).toEqual({ ano: 2026, mes: 10, dia: 29 });
    expect(parseDateParts('2026-12-03')).toEqual({ ano: 2026, mes: 11, dia: 3 });
    expect(parseDateParts('31/02/2026')).toBeNull();
    expect(parseDateParts('')).toBeNull();
    expect(toIsoDate('1/2/2027')).toBe('2027-02-01');
    expect(toIsoDate('amanhã')).toBe('');
  });

  it('converte hora de parede de São Paulo para o instante certo, sem depender do fuso da máquina', () => {
    // São Paulo é UTC-3 (sem horário de verão desde 2019).
    expect(new Date(zonedTimeToUtc(2026, 10, 29, 9, 0, SP)).toISOString()).toBe('2026-11-29T12:00:00.000Z');
    // Dia que estoura o mês vira o mês seguinte.
    expect(new Date(zonedTimeToUtc(2026, 10, 31, 0, 30, SP)).toISOString()).toBe('2026-12-01T03:30:00.000Z');
    // Fuso com horário de verão: o segundo cálculo corrige o deslocamento na virada.
    const ny = zonedTimeToUtc(2026, 2, 8, 12, 0, 'America/New_York');
    expect(new Date(ny).toISOString()).toBe('2026-03-08T16:00:00.000Z');
    // Logo depois de adiantar o relógio (02:00 -> 03:00): o primeiro palpite cai no fuso antigo.
    const virada = zonedTimeToUtc(2026, 2, 8, 3, 30, 'America/New_York');
    expect(new Date(virada).toISOString()).toBe('2026-03-08T07:30:00.000Z');
  });

  it('calcula o envio da regra (antes/depois, dias e horário) no fuso de São Paulo', () => {
    const antes = automationTimestampInZone('29/11/2026', 'antes', 1, '09:00', SP);
    expect(new Date(antes!).toISOString()).toBe('2026-11-28T12:00:00.000Z');
    const depois = automationTimestampInZone('03/12/2026', 'depois', -2, '18:30', SP);
    expect(new Date(depois!).toISOString()).toBe('2026-12-05T21:30:00.000Z');
    const horaInvalida = automationTimestampInZone('03/12/2026', 'depois', 0, 'xx:yy', SP);
    expect(new Date(horaInvalida!).toISOString()).toBe('2026-12-03T12:00:00.000Z');
    const semHora = automationTimestampInZone('03/12/2026', 'depois', 0, '', SP);
    expect(new Date(semHora!).toISOString()).toBe('2026-12-03T12:00:00.000Z');
    expect(automationTimestampInZone(undefined, 'antes', 1, '09:00', SP)).toBeNull();
  });

  it('dia de hoje no fuso, mesmo quando em UTC já é amanhã', () => {
    expect(todayIsoInTimezone(new Date('2026-11-28T02:00:00Z'), SP)).toBe('2026-11-27');
    expect(todayIsoInTimezone(new Date('2026-11-28T12:00:00Z'), SP)).toBe('2026-11-28');
  });

  it('chave de duplicata: mesmo atendimento e mesmo modelo; outra data é outra chave', () => {
    const a = buildDuplicateKey('5511999990000', '29/11/2026', '03/12/2026', 'cw_boas_vindas');
    expect(a).toBe('5511999990000|2026-11-29|2026-12-03|cw_boas_vindas');
    expect(buildDuplicateKey('5511999990000', '2026-11-29', '2026-12-03', 'cw_boas_vindas')).toBe(a);
    expect(buildDuplicateKey('5511999990000', '10/01/2027', '15/01/2027', 'cw_boas_vindas')).not.toBe(a);
    expect(duplicateKeyHasDates(a)).toBe(true);
    expect(duplicateKeyHasDates(buildDuplicateKey('5511999990000', null, '03/12/2026', 't'))).toBe(true);
    expect(duplicateKeyHasDates(buildDuplicateKey('5511999990000', '', undefined, 't'))).toBe(false);
  });

  it('variáveis automáticas: primeiro nome e as demais pela coluna', () => {
    expect(
      buildTemplateVariables({ nome: '  Ana Maria Souza ', servico: 'Avaliação inicial', unidade: 'Clínica Exemplo' }, [
        'nome',
        'servico',
        'unidade',
        'observacao',
      ])
    ).toEqual(['Ana', 'Avaliação inicial', 'Clínica Exemplo', '']);
    expect(buildTemplateVariables({}, ['nome', 'servico'])).toEqual(['', '']);
  });
});
