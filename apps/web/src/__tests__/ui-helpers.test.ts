import { describe, expect, it } from 'vitest';
import { computeCampaignStats, formatDateTime, percent } from '../lib/formatters';

describe('web/lib/formatters', () => {
  it('calcula estatísticas acumuladas do funil em computeCampaignStats', () => {
    const stats = {
      total: 8,
      na_fila: 1,
      enviando: 1,
      enviado: 1,
      entregue: 1,
      lido: 1,
      respondido: 1,
      falhou: 1,
      incerto: 1,
      cancelado: 1,
    };

    expect(computeCampaignStats({ stats })).toEqual({
      ...stats,
      lidos: 2,
      entregues: 3,
      enviados: 4,
      pendentes: 2,
    });
  });

  it('trata contadores ausentes como zero', () => {
    expect(computeCampaignStats({ stats: { total: 3, lido: 3 } })).toMatchObject({
      total: 3,
      na_fila: 0,
      incerto: 0,
      cancelado: 0,
      lidos: 3,
      entregues: 3,
      enviados: 3,
      pendentes: 0,
    });
    expect(computeCampaignStats({ stats: undefined as any })).toMatchObject({
      total: 0,
      lido: 0,
      lidos: 0,
      pendentes: 0,
    });
  });

  it('calcula percentual arredondado e retorna 0 quando total é 0', () => {
    expect(percent(0, 0)).toBe(0);
    expect(percent(1, 3)).toBe(33);
    expect(percent(2, 3)).toBe(67);
    expect(percent(5, 5)).toBe(100);
  });

  it('formata timestamp em pt-BR (dd/mm hh:mm)', () => {
    const ts = new Date(2026, 10, 28, 14, 30, 0).getTime();
    const formatted = formatDateTime(ts);
    expect(formatted).toContain('28/11');
    expect(formatted).toContain('14:30');
  });
});
