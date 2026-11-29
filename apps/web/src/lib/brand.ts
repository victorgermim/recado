/**
 * White label: nome, cor e logo da marca vêm de variáveis de ambiente lidas no build
 * (NEXT_PUBLIC_BRAND_NAME, NEXT_PUBLIC_BRAND_COLOR, NEXT_PUBLIC_BRAND_LOGO_URL). Sem elas, a
 * marca é "Recado". Os tons derivados (hover, fundos suaves, bordas) saem da cor principal no CSS
 * (`color-mix`), então trocar uma variável muda o painel inteiro.
 */

export interface Brand {
  nome: string;
  /** Cor principal em #rrggbb. */
  cor: string;
  /** Texto legível sobre a cor principal (preto ou branco, pelo contraste). */
  corTexto: '#000000' | '#ffffff';
  /** Logo próprio (caminho em /public ou URL https). Nulo = logo neutro em SVG. */
  logoUrl: string | null;
}

export const DEFAULT_BRAND_NAME = 'Recado';
export const DEFAULT_BRAND_COLOR = '#7c3aed';

/** "#abc" ou "#aabbcc" (com ou sem #) -> "#aabbcc". Qualquer outra coisa -> null. */
export function normalizeHexColor(raw: string | undefined | null): string | null {
  const value = (raw ?? '').trim().replace(/^#/, '').toLowerCase();
  if (/^[0-9a-f]{3}$/.test(value)) {
    return `#${value
      .split('')
      .map((c) => c + c)
      .join('')}`;
  }
  return /^[0-9a-f]{6}$/.test(value) ? `#${value}` : null;
}

/** Preto ou branco, o que tiver mais contraste com a cor (luminância relativa do WCAG). */
export function contrastTextColor(hex: string): '#000000' | '#ffffff' {
  const [r, g, b] = [1, 3, 5].map((i) => {
    const c = parseInt(hex.slice(i, i + 2), 16) / 255;
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  const luminance = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  // Contraste com preto (L + 0.05) / 0.05 contra branco 1.05 / (L + 0.05).
  return (luminance + 0.05) / 0.05 > 1.05 / (luminance + 0.05) ? '#000000' : '#ffffff';
}

/** Aceita só caminho local ("/logo.svg") ou https: nada de javascript:, data: ou http. */
export function safeLogoUrl(raw: string | undefined | null): string | null {
  const value = (raw ?? '').trim();
  if (!value) return null;
  if (value.startsWith('/') && !value.startsWith('//')) return value;
  try {
    return new URL(value).protocol === 'https:' ? value : null;
  } catch {
    return null;
  }
}

export function resolveBrand(source: {
  NEXT_PUBLIC_BRAND_NAME?: string;
  NEXT_PUBLIC_BRAND_COLOR?: string;
  NEXT_PUBLIC_BRAND_LOGO_URL?: string;
}): Brand {
  const cor = normalizeHexColor(source.NEXT_PUBLIC_BRAND_COLOR) ?? DEFAULT_BRAND_COLOR;
  return {
    nome: (source.NEXT_PUBLIC_BRAND_NAME ?? '').trim() || DEFAULT_BRAND_NAME,
    cor,
    corTexto: contrastTextColor(cor),
    logoUrl: safeLogoUrl(source.NEXT_PUBLIC_BRAND_LOGO_URL),
  };
}

// Acesso direto a cada variável: o Next só grava no bundle `process.env.NEXT_PUBLIC_*` escrito assim.
export const brand: Brand = resolveBrand({
  NEXT_PUBLIC_BRAND_NAME: process.env.NEXT_PUBLIC_BRAND_NAME,
  NEXT_PUBLIC_BRAND_COLOR: process.env.NEXT_PUBLIC_BRAND_COLOR,
  NEXT_PUBLIC_BRAND_LOGO_URL: process.env.NEXT_PUBLIC_BRAND_LOGO_URL,
});
