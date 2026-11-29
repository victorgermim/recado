'use client';

import React, { useEffect, useState } from 'react';
import { brand } from '@/lib/brand';

let initialSplashCompleted = false;

/**
 * Mantém a animação do loader visível por tempo suficiente (~2,2s) na abertura
 * ou recarregamento da página, sem atrasar navegações internas depois disso.
 */
export function useSplashGate(ready: boolean, minDurationMs = 2200) {
  const [minElapsed, setMinElapsed] = useState(() => initialSplashCompleted);
  const [fadingOut, setFadingOut] = useState(false);
  const [visible, setVisible] = useState(() => !initialSplashCompleted);

  useEffect(() => {
    if (initialSplashCompleted) return;
    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const delay = reduced ? 350 : minDurationMs;
    const timer = window.setTimeout(() => {
      setMinElapsed(true);
    }, delay);
    return () => window.clearTimeout(timer);
  }, [minDurationMs]);

  useEffect(() => {
    if (!ready || !minElapsed || initialSplashCompleted) return;
    setFadingOut(true);
    const fadeTimer = window.setTimeout(() => {
      initialSplashCompleted = true;
      setVisible(false);
    }, 320);
    return () => window.clearTimeout(fadeTimer);
  }, [ready, minElapsed]);

  return { showSplash: visible || !ready, fadingOut };
}

/** Balão de conversa com três pontos: o logo neutro do Recado (white label sem logo próprio). */
const PATH_BALAO =
  'M14 8h36a9 9 0 0 1 9 9v22a9 9 0 0 1-9 9H31L18 58V48h-4a9 9 0 0 1-9-9V17a9 9 0 0 1 9-9z';
const PONTOS = [21, 32, 43];

export type BrandLogoVariant = 'white' | 'dark';

/**
 * Marca do painel. Com NEXT_PUBLIC_BRAND_LOGO_URL usa a imagem da marca; sem ela, desenha o
 * balão na cor da marca (NEXT_PUBLIC_BRAND_COLOR).
 */
export function BrandLogo({
  variant = 'white',
  className,
  label = brand.nome,
}: {
  variant?: BrandLogoVariant;
  className?: string;
  label?: string;
}) {
  if (brand.logoUrl) {
    // eslint-disable-next-line @next/next/no-img-element
    return <img src={brand.logoUrl} alt={label} className={className} style={{ maxWidth: '100%', height: 'auto' }} />;
  }
  return (
    <svg viewBox="0 0 64 64" fill="none" role="img" aria-label={label} className={className}>
      <path d={PATH_BALAO} fill="var(--marca)" />
      {PONTOS.map((cx) => (
        <circle key={cx} cx={cx} cy="28" r="4" fill={variant === 'dark' ? '#ffffff' : 'var(--marca-contraste)'} />
      ))}
    </svg>
  );
}

export function BrandLoader({
  size = 'lg',
  theme = 'dark',
  label,
}: {
  size?: 'lg' | 'md';
  theme?: 'dark' | 'light';
  label?: string;
}) {
  const isLight = theme === 'light';

  return (
    <div
      className={`logo-loader logo-loader-${size} ${isLight ? 'logo-loader-light' : 'logo-loader-dark'}`}
      role="status"
      aria-live="polite"
      aria-label={label || `Carregando ${brand.nome}`}
    >
      <div className="logo-loader-stage">
        <div className="logo-loader-glow" aria-hidden="true" />
        {brand.logoUrl ? (
          // eslint-disable-next-line @next/next/no-img-element
          <img className="logo-loader-svg" src={brand.logoUrl} alt="" aria-hidden="true" />
        ) : (
          <svg className="logo-loader-svg" viewBox="0 0 64 64" fill="none" aria-hidden="true">
            <g className="logo-loader-ghost">
              <path d={PATH_BALAO} />
            </g>
            <path className="logo-loader-letter" d={PATH_BALAO} pathLength={100} />
            {PONTOS.map((cx, i) => (
              <circle key={cx} className={`logo-loader-dot logo-loader-dot-${i + 1}`} cx={cx} cy="28" r="4" />
            ))}
          </svg>
        )}
      </div>

      {size === 'lg' && (
        <div className="logo-loader-track" aria-hidden="true">
          <span className="logo-loader-bar" />
        </div>
      )}

      {label && <span className="logo-loader-label">{label}</span>}
    </div>
  );
}
