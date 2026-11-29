'use client';

import React, { useState } from 'react';

/**
 * Botão de ação que pede confirmação no próprio lugar (sem pop-up do navegador):
 * o primeiro clique troca o botão por "Confirmar" + "Voltar".
 */
export function ConfirmButton({
  label,
  confirmLabel,
  onConfirm,
  className = 'btn-sec',
  danger = false,
}: {
  label: string;
  confirmLabel: string;
  onConfirm: () => Promise<unknown> | unknown;
  className?: string;
  danger?: boolean;
}) {
  const [armed, setArmed] = useState(false);
  const [busy, setBusy] = useState(false);

  if (!armed) {
    return (
      <button type="button" className={className} onClick={() => setArmed(true)}>
        {label}
      </button>
    );
  }

  return (
    <span className="confirmacao-inline" role="group" aria-label={label}>
      <button
        type="button"
        className={danger ? 'btn btn-perigo' : 'btn'}
        disabled={busy}
        onClick={async () => {
          setBusy(true);
          try {
            await onConfirm();
          } finally {
            setBusy(false);
            setArmed(false);
          }
        }}
      >
        {busy ? 'Aguarde…' : confirmLabel}
      </button>
      <button type="button" className="btn-sec" disabled={busy} onClick={() => setArmed(false)}>
        Voltar
      </button>
    </span>
  );
}
