'use client';

import React, { useEffect, useId, useRef, useState } from 'react';

export interface CustomSelectOption {
  value: string;
  label: string;
  disabled?: boolean;
}

export function CustomSelect({
  value,
  onChange,
  options,
  disabled = false,
  placeholder = 'Selecione…',
  ariaLabel,
  className = '',
  style,
}: {
  value: string;
  onChange: (value: string) => void;
  options: CustomSelectOption[];
  disabled?: boolean;
  placeholder?: string;
  ariaLabel?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  const [open, setOpen] = useState(false);
  const [openUp, setOpenUp] = useState(false);
  const [highlightIdx, setHighlightIdx] = useState(-1);
  const rootRef = useRef<HTMLDivElement>(null);
  const listId = useId();

  const selected = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;

    function handleClickOutside(e: MouseEvent) {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }

    function handleKeyDown(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setOpen(false);
      }
    }

    document.addEventListener('mousedown', handleClickOutside);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open]);

  function toggleOpen() {
    if (disabled) return;
    if (!open && rootRef.current) {
      const rect = rootRef.current.getBoundingClientRect();
      const spaceBelow = window.innerHeight - rect.bottom;
      setOpenUp(spaceBelow < 240 && rect.top > spaceBelow);
      const idx = options.findIndex((o) => o.value === value);
      setHighlightIdx(idx >= 0 ? idx : 0);
    }
    setOpen((v) => !v);
  }

  function handleSelect(opt: CustomSelectOption, e?: React.MouseEvent) {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (opt.disabled) return;
    onChange(opt.value);
    setOpen(false);
  }

  function handleTriggerKeyDown(e: React.KeyboardEvent<HTMLButtonElement>) {
    if (disabled) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        toggleOpen();
        return;
      }
      const delta = e.key === 'ArrowDown' ? 1 : -1;
      let next = highlightIdx;
      for (let i = 0; i < options.length; i++) {
        next = (next + delta + options.length) % options.length;
        if (!options[next]?.disabled) break;
      }
      setHighlightIdx(next);
    } else if (e.key === 'Enter' || e.key === ' ') {
      if (open && highlightIdx >= 0 && options[highlightIdx]) {
        e.preventDefault();
        handleSelect(options[highlightIdx]);
      }
    }
  }

  return (
    <div
      ref={rootRef}
      className={`cselect${open ? ' aberto' : ''}${disabled ? ' desabilitado' : ''} ${className}`.trim()}
      style={style}
    >
      <button
        type="button"
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-haspopup="listbox"
        aria-label={ariaLabel}
        disabled={disabled}
        className="cselect-trigger"
        onClick={(e) => {
          e.preventDefault();
          e.stopPropagation();
          toggleOpen();
        }}
        onKeyDown={handleTriggerKeyDown}
      >
        <span className={`cselect-valor${!selected ? ' placeholder' : ''}`}>
          {selected ? selected.label : placeholder}
        </span>
        <svg
          className="cselect-seta"
          viewBox="0 0 20 20"
          width="16"
          height="16"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M5.5 7.75L10 12.25L14.5 7.75" />
        </svg>
      </button>

      {open && (
        <ul
          id={listId}
          role="listbox"
          className={`cselect-menu${openUp ? ' para-cima' : ''}`}
          onClick={(e) => e.stopPropagation()}
        >
          {options.map((opt, idx) => {
            const isSelected = opt.value === value;
            const isHighlighted = idx === highlightIdx;
            return (
              <li key={opt.value} role="none">
                <button
                  type="button"
                  role="option"
                  aria-selected={isSelected}
                  disabled={opt.disabled}
                  data-value={opt.value}
                  className={`cselect-opcao${isSelected ? ' selecionada' : ''}${
                    isHighlighted ? ' foco' : ''
                  }`}
                  onMouseEnter={() => setHighlightIdx(idx)}
                  onClick={(e) => handleSelect(opt, e)}
                >
                  <span>{opt.label}</span>
                  {isSelected && (
                    <svg
                      className="cselect-check"
                      viewBox="0 0 20 20"
                      width="15"
                      height="15"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="2.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      aria-hidden="true"
                    >
                      <path d="M4.5 10.5L8.25 14.25L15.5 6.5" />
                    </svg>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
