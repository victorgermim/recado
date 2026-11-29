'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { API_URL } from '@/lib/api';
import { BrandLogo } from '@/components/BrandLogo';
import { brand } from '@/lib/brand';

export default function LoginPage() {
  const router = useRouter();
  const { user, login } = useApp();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [demoAvailable, setDemoAvailable] = useState(false);
  const [error, setError] = useState('');
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (user) {
      router.replace('/envios');
    }
  }, [user, router]);

  useEffect(() => {
    let active = true;
    fetch(`${API_URL}/health`)
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (active && data?.demoMode) {
          setDemoAvailable(true);
        }
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError('');
    setSubmitting(true);
    try {
      await login(email, password);
      router.replace('/envios');
    } catch (err: any) {
      setError(err?.message || 'Não foi possível entrar.');
    } finally {
      setSubmitting(false);
    }
  }

  function handleFillDemo() {
    setEmail('demo@exemplo.com');
    setPassword('recado-demo');
    setError('');
  }

  return (
    <div className="login-palco">
      <div className="login-container">
        <section className="login-vitrine" aria-label={`Sobre o ${brand.nome}`}>
          <div className="login-vitrine-topo">
            <span className="login-badge">Hotelaria e serviços · mensagens transacionais</span>
            <h2>Do check-in ao volte sempre, a mensagem certa na hora certa.</h2>
            <p>
              Boas-vindas, lembretes da estadia e pós-estadia para quem é seu cliente, com opt-out
              respeitado e as respostas caindo direto no atendimento da equipe.
            </p>
          </div>

          <ul className="login-destaques">
            <li>
              <span className="login-destaque-icone">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" />
                  <path d="M14 2v6h6M8 13h8M8 17h5" strokeLinecap="round" />
                </svg>
              </span>
              <div>
                <strong>Reservas por Excel ou CSV</strong>
                <small>Junta a família no mesmo telefone e aponta duplicatas antes de agendar.</small>
              </div>
            </li>
            <li>
              <span className="login-destaque-icone">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                  <rect x="3" y="4" width="18" height="18" rx="2" />
                  <path d="M16 2v4M8 2v4M3 10h18" strokeLinecap="round" />
                </svg>
              </span>
              <div>
                <strong>Jornada de Check-in e Check-out</strong>
                <small>Boas-vindas antes da chegada e volte sempre depois da saída, agendados sozinhos.</small>
              </div>
            </li>
            <li>
              <span className="login-destaque-icone">
                <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                  <path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z" />
                </svg>
              </span>
              <div>
                <strong>Fila confiável + atendimento integrado</strong>
                <small>Ritmo e limite por canal, nunca envia em dobro e respeita quem pede para sair.</small>
              </div>
            </li>
          </ul>
        </section>

        <form className="login-card" onSubmit={handleSubmit}>
          <div className="login-topo">
            <div className="login-logo">
              <BrandLogo variant="white" />
            </div>
            <div>
              <div className="cabecalho-eyebrow" style={{ marginBottom: 2 }}>
                Painel da equipe
              </div>
              <h1 style={{ fontSize: 26, fontWeight: 800 }}>{brand.nome}</h1>
            </div>
          </div>

          <p className="muted" style={{ marginBottom: 22, lineHeight: 1.5 }}>
            Entre com sua conta da equipe para acompanhar envios, clientes e automações.
          </p>

          <label className="campo">
            <span>E-mail da equipe</span>
            <input
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="demo@exemplo.com"
            />
          </label>

          <div className="campo">
            <label htmlFor="login-senha-input" className="campo-rotulo">
              Senha
            </label>
            <div className="campo-senha">
              <input
                id="login-senha-input"
                type={showPassword ? 'text' : 'password'}
                required
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="••••••••"
              />
              <button
                type="button"
                className="btn-olho"
                aria-label={showPassword ? 'Ocultar caracteres' : 'Exibir caracteres'}
                onClick={() => setShowPassword((v) => !v)}
              >
                {showPassword ? (
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M17.94 17.94A10.07 10.07 0 0 1 12 20c-7 0-11-8-11-8a18.45 18.45 0 0 1 5.06-5.94M9.9 4.24A9.12 9.12 0 0 1 12 4c7 0 11 8 11 8a18.5 18.5 0 0 1-2.16 3.19m-6.72-1.07a3 3 0 1 1-4.24-4.24" strokeLinecap="round" strokeLinejoin="round" />
                    <line x1="1" y1="1" x2="23" y2="23" strokeLinecap="round" />
                  </svg>
                ) : (
                  <svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" strokeWidth="2">
                    <path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8z" />
                    <circle cx="12" cy="12" r="3" />
                  </svg>
                )}
              </button>
            </div>
          </div>

          {error && <p className="tag-erro bloco">{error}</p>}

          <button
            type="submit"
            className="btn btn-grande"
            disabled={submitting}
            style={{ width: '100%', marginTop: 8 }}
          >
            {submitting ? 'Entrando…' : `Entrar no ${brand.nome} →`}
          </button>

          {demoAvailable && (
            <div className="login-demo-box">
              <div>
                <strong>Ambiente de demonstração</strong>
                <small>
                  <code>demo@exemplo.com</code> · <code>recado-demo</code>
                </small>
              </div>
              <button type="button" className="btn-mini" onClick={handleFillDemo}>
                Preencher
              </button>
            </div>
          )}
        </form>
      </div>
    </div>
  );
}
