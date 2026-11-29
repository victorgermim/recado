import { describe, expect, it } from 'vitest';
import { sampleFileName, shiftSampleDates } from '../lib/sample';

const CSV = [
  'nome;telefone;checkin;checkout;horario',
  'Ana;(11) 90000-0101;28/11/2026;03/12/2026;14:30',
  'Bia;(11) 90000-0103;30/11/2026;04/12/2026;15:00',
].join('\n');

describe('web/lib/sample', () => {
  it('desloca a lista para o primeiro check-in cair 3 dias à frente, mantendo as distâncias', () => {
    const hoje = new Date(2027, 0, 30, 15, 45); // 30/01/2027, à tarde
    const { texto, inicio, fim } = shiftSampleDates(CSV, hoje);
    expect(texto).toContain('Ana;(11) 90000-0101;02/02/2027;07/02/2027;14:30');
    expect(texto).toContain('Bia;(11) 90000-0103;04/02/2027;08/02/2027;15:00');
    expect(new Date(inicio).toISOString().slice(0, 10)).toBe('2027-02-02');
    expect(new Date(fim).toISOString().slice(0, 10)).toBe('2027-02-08');
    expect(sampleFileName(inicio, fim)).toBe('clientes-02-02-a-08-02.csv');
  });

  it('funciona também para trás (lista no futuro distante) e sem datas devolve o texto igual', () => {
    const { texto } = shiftSampleDates(CSV, new Date(2026, 0, 1), 10);
    expect(texto).toContain(';11/01/2026;16/01/2026;');
    const semDatas = shiftSampleDates('nome;telefone\nAna;1', new Date(2026, 5, 1));
    expect(semDatas.texto).toBe('nome;telefone\nAna;1');
    expect(semDatas.inicio).toBe(semDatas.fim);
  });
});
