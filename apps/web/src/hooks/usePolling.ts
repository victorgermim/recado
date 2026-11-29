'use client';

import { useEffect, useRef } from 'react';

/**
 * Chama `fn` a cada `intervalMs` enquanto `enabled` for verdadeiro e a aba estiver visível.
 * Uma chamada nunca começa antes da anterior terminar.
 */
export function usePolling(fn: () => Promise<unknown>, intervalMs: number, enabled: boolean) {
  const fnRef = useRef(fn);
  fnRef.current = fn;

  useEffect(() => {
    if (!enabled) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const tick = async () => {
      if (cancelled) return;
      if (typeof document === 'undefined' || document.visibilityState === 'visible') {
        try {
          await fnRef.current();
        } catch {
          // erro transitório: tenta de novo no próximo ciclo
        }
      }
      if (!cancelled) timer = setTimeout(tick, intervalMs);
    };

    timer = setTimeout(tick, intervalMs);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [intervalMs, enabled]);
}
