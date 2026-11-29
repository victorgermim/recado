'use client';

import React, { useEffect, useState } from 'react';
import { useApp } from '@/context/AppContext';

const MIN_LENGTH = 8;

/**
 * Troca da própria senha. As outras sessões abertas com a senha antiga caem.
 * `obrigatorio`: primeiro acesso (senha provisória criada pelo banco). Não fecha nem cancela:
 * ou define a senha, ou sai.
 */
export function ChangePasswordModal({
  onClose,
  obrigatorio = false,
}: {
  onClose: () => void;
  obrigatorio?: boolean;
}) {
  const { trocarSenha } = useApp();
  const [atual, setAtual] = useState('');
  const [nova, setNova] = useState('');
  const [confirmacao, setConfirmacao] = useState('');
  const [erro, setErro] = useState('');
  const [ok, setOk] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !obrigatorio) onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose, obrigatorio]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setErro('');
    if (nova.length < MIN_LENGTH) {
      setErro(`A nova senha precisa ter pelo menos ${MIN_LENGTH} caracteres.`);
      return;
    }
    if (nova !== confirmacao) {
      setErro('A confirmação não bate com a nova senha.');
      return;
    }
    setBusy(true);
    try {
      await trocarSenha(atual, nova);
      setOk(true);
    } catch (err) {
      setErro((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-fundo" onClick={obrigatorio ? undefined : onClose}>
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trocar-senha-titulo"
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <strong id="trocar-senha-titulo">{obrigatorio ? 'Defina sua senha' : 'Trocar minha senha'}</strong>
          {!obrigatorio && (
            <button
              type="button"
              className="btn-fechar-modal"
              aria-label="Dispensar janela"
              onClick={onClose}
            >
              ✕
            </button>
          )}
        </header>
        {obrigatorio && (
          <p className="muted pequeno" style={{ marginTop: 0 }}>
            Primeiro acesso: troque a senha provisória por uma só sua para liberar o painel.
          </p>
        )}
        {ok ? (
          <>
            <p className="tag-ok bloco">Senha alterada. As outras sessões abertas foram encerradas.</p>
            <button type="button" className="btn" onClick={onClose}>
              Fechar
            </button>
          </>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)}>
            <label className="campo">
              <span>{obrigatorio ? 'Senha provisória' : 'Senha atual'}</span>
              <input
                type="password"
                autoComplete="current-password"
                required
                value={atual}
                onChange={(e) => setAtual(e.target.value)}
              />
            </label>
            <label className="campo">
              <span>Nova senha</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={MIN_LENGTH}
                value={nova}
                onChange={(e) => setNova(e.target.value)}
                placeholder={`Mínimo ${MIN_LENGTH} caracteres`}
              />
            </label>
            <label className="campo">
              <span>Repita a nova senha</span>
              <input
                type="password"
                autoComplete="new-password"
                required
                value={confirmacao}
                onChange={(e) => setConfirmacao(e.target.value)}
              />
            </label>
            {erro && (
              <p className="tag-erro bloco" role="alert">
                {erro}
              </p>
            )}
            <div className="linha-acoes">
              <button type="submit" className="btn" disabled={busy}>
                {busy ? 'Salvando…' : 'Salvar nova senha'}
              </button>
              <button type="button" className="btn-sec" onClick={onClose}>
                {obrigatorio ? 'Sair' : 'Cancelar'}
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
}
