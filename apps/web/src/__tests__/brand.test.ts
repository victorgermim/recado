import { describe, expect, it } from 'vitest';
import {
  brand,
  contrastTextColor,
  DEFAULT_BRAND_COLOR,
  normalizeHexColor,
  resolveBrand,
  safeLogoUrl,
} from '../lib/brand';

describe('web/lib/brand (white label)', () => {
  it('sem variáveis, a marca é Recado com a cor padrão e o logo neutro', () => {
    expect(resolveBrand({})).toEqual({
      nome: 'Recado',
      cor: DEFAULT_BRAND_COLOR,
      corTexto: '#ffffff',
      logoUrl: null,
    });
    expect(brand.nome).toBeTruthy();
  });

  it('usa nome, cor e logo do ambiente', () => {
    expect(
      resolveBrand({
        NEXT_PUBLIC_BRAND_NAME: '  Academia Modelo ',
        NEXT_PUBLIC_BRAND_COLOR: 'fc0',
        NEXT_PUBLIC_BRAND_LOGO_URL: '/marca/logo.svg',
      })
    ).toEqual({ nome: 'Academia Modelo', cor: '#ffcc00', corTexto: '#000000', logoUrl: '/marca/logo.svg' });
  });

  it('normaliza cores hexadecimais e recusa o resto', () => {
    expect(normalizeHexColor('#0F766E')).toBe('#0f766e');
    expect(normalizeHexColor('abc')).toBe('#aabbcc');
    expect(normalizeHexColor('red')).toBeNull();
    expect(normalizeHexColor(undefined)).toBeNull();
    expect(resolveBrand({ NEXT_PUBLIC_BRAND_COLOR: 'url(javascript:x)' }).cor).toBe(DEFAULT_BRAND_COLOR);
  });

  it('escolhe texto preto ou branco pelo contraste', () => {
    expect(contrastTextColor('#000000')).toBe('#ffffff');
    expect(contrastTextColor('#ffffff')).toBe('#000000');
    expect(contrastTextColor('#020202')).toBe('#ffffff');
  });

  it('logo só de caminho local ou https', () => {
    expect(safeLogoUrl('https://cdn.exemplo.com/logo.png')).toBe('https://cdn.exemplo.com/logo.png');
    expect(safeLogoUrl('http://cdn.exemplo.com/logo.png')).toBeNull();
    expect(safeLogoUrl('//cdn.exemplo.com/logo.png')).toBeNull();
    expect(safeLogoUrl('javascript:alert(1)')).toBeNull();
    expect(safeLogoUrl('nao e url')).toBeNull();
    expect(safeLogoUrl('  ')).toBeNull();
    expect(safeLogoUrl(null)).toBeNull();
  });
});
