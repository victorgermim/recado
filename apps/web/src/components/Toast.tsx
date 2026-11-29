'use client';

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';

export type ToastKind = 'success' | 'error' | 'info';

interface ToastItem {
  id: number;
  kind: ToastKind;
  message: string;
}

interface ToastContextValue {
  push: (kind: ToastKind, message: string) => void;
  success: (message: string) => void;
  error: (message: string) => void;
  info: (message: string) => void;
}

const ToastContext = createContext<ToastContextValue>({
  push: () => {},
  success: () => {},
  error: () => {},
  info: () => {},
});

let nextToastId = 1;

export function ToastProvider({ children }: { children: React.ReactNode }) {
  const [items, setItems] = useState<ToastItem[]>([]);

  const remove = useCallback((id: number) => {
    setItems((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const push = useCallback(
    (kind: ToastKind, message: string) => {
      const id = nextToastId++;
      setItems((prev) => [...prev.slice(-3), { id, kind, message }]);
      window.setTimeout(() => remove(id), 3400);
    },
    [remove]
  );

  const api = useMemo<ToastContextValue>(
    () => ({
      push,
      success: (m) => push('success', m),
      error: (m) => push('error', m),
      info: (m) => push('info', m),
    }),
    [push]
  );

  return (
    <ToastContext.Provider value={api}>
      {children}
      {items.length > 0 && (
        <div className="toast-stack" role="region" aria-label="Notificações">
          {items.map((item) => (
            <div key={item.id} className={`toast-item toast-${item.kind}`} role="status">
              <span className="toast-icone" aria-hidden="true">
                {item.kind === 'success' ? (
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.4">
                    <path d="M4.5 10.5L8.2 14.2L15.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
                  </svg>
                ) : item.kind === 'error' ? (
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <path d="M6 6l8 8M14 6l-8 8" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2">
                    <circle cx="10" cy="10" r="7" />
                    <path d="M10 9v4M10 6.5h.01" strokeLinecap="round" />
                  </svg>
                )}
              </span>
              <span className="toast-texto">{item.message}</span>
              <button
                type="button"
                className="toast-fechar"
                aria-label="Fechar notificação"
                onClick={() => remove(item.id)}
              >
                ✕
              </button>
              <span className="toast-progresso" aria-hidden="true" />
            </div>
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}

export function useToast() {
  return useContext(ToastContext);
}

export function CopyButton({
  value,
  toastMessage = 'Copiado para a área de transferência!',
  title = 'Copiar',
}: {
  value: string;
  toastMessage?: string;
  title?: string;
}) {
  const [copied, setCopied] = useState(false);
  const toast = useToast();

  async function handleCopy(e: React.MouseEvent) {
    e.preventDefault();
    e.stopPropagation();
    try {
      await navigator.clipboard.writeText(value);
      setCopied(true);
      toast.success(toastMessage);
      window.setTimeout(() => setCopied(false), 1600);
    } catch {
      toast.error('Não foi possível copiar.');
    }
  }

  return (
    <button
      type="button"
      className={`btn-copiar${copied ? ' copiado' : ''}`}
      onClick={(e) => void handleCopy(e)}
      title={copied ? 'Copiado!' : title}
      aria-label={title}
    >
      {copied ? (
        <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="2.4">
          <path d="M4.5 10.5L8.2 14.2L15.5 6.5" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 20 20" width="13" height="13" fill="none" stroke="currentColor" strokeWidth="1.8">
          <rect x="7" y="7" width="9" height="9" rx="2" />
          <path d="M4.5 13H4a1.5 1.5 0 0 1-1.5-1.5V4A1.5 1.5 0 0 1 4 2.5h7.5A1.5 1.5 0 0 1 13 4v.5" />
        </svg>
      )}
    </button>
  );
}
