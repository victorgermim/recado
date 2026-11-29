'use client';

import React, { useEffect, useState } from 'react';

export function NumberInput({
  value,
  defaultValue,
  onChange,
  onBlurValue,
  min = 1,
  max,
  step = 50,
  placeholder = '',
  disabled = false,
  ariaLabel,
  compact = false,
}: {
  value?: string;
  defaultValue?: string;
  onChange?: (val: string) => void;
  onBlurValue?: (val: string) => void;
  min?: number;
  max?: number;
  step?: number;
  placeholder?: string;
  disabled?: boolean;
  ariaLabel?: string;
  compact?: boolean;
}) {
  const controlled = value !== undefined;
  const [internal, setInternal] = useState(defaultValue ?? '');

  useEffect(() => {
    if (!controlled) setInternal(defaultValue ?? '');
  }, [controlled, defaultValue]);

  const current = controlled ? value : internal;

  function setVal(next: string, commit = false) {
    if (!controlled) setInternal(next);
    onChange?.(next);
    if (commit) onBlurValue?.(next);
  }

  function adjust(delta: number) {
    if (disabled) return;
    const parsed = Number(current);
    const base = Number.isFinite(parsed) && current.trim() !== '' ? parsed : 0;
    let next = base + delta;
    if (next < min) next = min;
    if (max !== undefined && next > max) next = max;
    setVal(String(next), true);
  }

  return (
    <div className={`num-input${compact ? ' compacto' : ''}${disabled ? ' desabilitado' : ''}`}>
      <input
        type="number"
        min={min}
        max={max}
        placeholder={placeholder}
        disabled={disabled}
        aria-label={ariaLabel}
        value={current}
        onChange={(e) => setVal(e.target.value)}
        onBlur={(e) => onBlurValue?.(e.target.value)}
      />
      <div className="num-input-acoes">
        <button
          type="button"
          className="num-input-btn"
          disabled={disabled}
          tabIndex={-1}
          aria-label="Diminuir"
          onClick={() => adjust(-step)}
        >
          −
        </button>
        <button
          type="button"
          className="num-input-btn"
          disabled={disabled}
          tabIndex={-1}
          aria-label="Aumentar"
          onClick={() => adjust(step)}
        >
          +
        </button>
      </div>
    </div>
  );
}
