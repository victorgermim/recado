'use client';

import React, { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  CATEGORY_LABELS,
  CHANNEL_LABELS,
  CanalType,
  MESSAGE_STATUS_LABELS,
  MessageStatus,
  TEMPLATE_STATUS_LABELS,
  TemplateCategory,
  TemplateStatus,
} from '@recado/shared';
import { CampaignItem, useApp } from '@/context/AppContext';
import { computeCampaignStats, formatDateTime, percent } from '@/lib/formatters';
import { SENDERS_LEVEL_CLASS, senderPhoneLabel, senderStatusLine, sendersHealth } from '@/lib/senders';
import { usePolling } from '@/hooks/usePolling';
import { ChangePasswordModal } from '@/components/ChangePasswordModal';
import { BrandLogo, BrandLoader, useSplashGate } from '@/components/BrandLogo';
import { brand } from '@/lib/brand';

export { computeCampaignStats, formatDateTime, percent };

export function useEscapeKey(onEscape: () => void, active = true) {
  useEffect(() => {
    if (!active) return;
    const handler = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onEscape();
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [onEscape, active]);
}

export function PageHeader({
  titulo,
  sub,
  acoes,
}: {
  titulo: string;
  sub?: string;
  acoes?: React.ReactNode;
}) {
  return (
    <header className="cabecalho">
      <div>
        <h1>{titulo}</h1>
        {sub && <p>{sub}</p>}
      </div>
      {acoes && <div className="cabecalho-acoes">{acoes}</div>}
    </header>
  );
}

export function EmptyState({
  icone,
  titulo,
  descricao,
  acao,
}: {
  icone?: React.ReactNode;
  titulo: string;
  descricao: string;
  acao?: React.ReactNode;
}) {
  return (
    <div className="estado-vazio">
      {icone && <div className="estado-vazio-icone">{icone}</div>}
      <strong>{titulo}</strong>
      <p>{descricao}</p>
      {acao && <div className="estado-vazio-acao">{acao}</div>}
    </div>
  );
}

export function StatusBadge({ status }: { status: MessageStatus }) {
  return <span className={`selo selo-${status}`}>{MESSAGE_STATUS_LABELS[status]}</span>;
}

export function TemplateStatusBadge({ status }: { status: TemplateStatus }) {
  return <span className={`selo selo-tpl-${status}`}>{TEMPLATE_STATUS_LABELS[status] ?? status}</span>;
}

export function CategoryBadge({ categoria }: { categoria: TemplateCategory }) {
  return <span className={`selo selo-cat-${categoria}`}>{CATEGORY_LABELS[categoria] ?? categoria}</span>;
}

export function ChannelBadge({ canal }: { canal: CanalType }) {
  return <span className={`selo selo-canal-${canal}`}>{CHANNEL_LABELS[canal] ?? canal}</span>;
}

export function ProgressBar({
  campaign,
  live = false,
}: {
  campaign: CampaignItem;
  live?: boolean;
}) {
  const s = computeCampaignStats(campaign);
  const parts: Array<[MessageStatus, number]> = [
    ['respondido', s.respondido],
    ['lido', s.lido],
    ['entregue', s.entregue],
    ['enviado', s.enviado],
    ['incerto', s.incerto],
    ['falhou', s.falhou],
    ['cancelado', s.cancelado],
  ];
  const summary = parts
    .filter(([, count]) => count > 0)
    .map(([key, count]) => `${MESSAGE_STATUS_LABELS[key]}: ${count}`)
    .join(' · ');

  return (
    <div
      className={`barra${live ? ' barra-live' : ''}`}
      aria-label="Situação das mensagens"
      title={summary || 'Aguardando início dos envios'}
    >
      {parts.map(([key, count]) =>
        count ? (
          <span
            key={key}
            className={`seg seg-${key}`}
            title={`${MESSAGE_STATUS_LABELS[key]}: ${count}`}
            style={{ width: `${(count / Math.max(1, s.total)) * 100}%` }}
          />
        ) : null
      )}
    </div>
  );
}

function renderFormattedText(chunk: string, prefix: string) {
  return chunk.split(/(\*[^*\n]+\*)/g).map((part, i) =>
    /^\*[^*\n]+\*$/.test(part) ? (
      <strong key={`${prefix}-${i}`}>{part.slice(1, -1)}</strong>
    ) : (
      <span key={`${prefix}-${i}`}>{part}</span>
    )
  );
}

export function WhatsAppBubble({
  texto,
  hora = '09:41',
  lida = true,
}: {
  texto: string;
  hora?: string;
  lida?: boolean;
}) {
  return (
    <div className="bolha">
      {texto.split(/(\{\{\d+\}\})/).map((segment, idx) =>
        /^\{\{\d+\}\}$/.test(segment) ? (
          <mark key={idx}>{segment}</mark>
        ) : (
          renderFormattedText(segment, String(idx))
        )
      )}
      <span className="bolha-hora">
        {hora}
        {lida && <span className="bolha-ticks">✓✓</span>}
      </span>
    </div>
  );
}

export function PhonePreview({
  children,
  titulo = brand.nome,
  subtitulo = 'online',
}: {
  children: React.ReactNode;
  titulo?: string;
  subtitulo?: string;
}) {
  return (
    <div className="celular">
      <div className="celular-status">
        <span>09:41</span>
        <span>5G · 94%</span>
      </div>
      <div className="celular-topo">
        <div className="celular-avatar">
          <BrandLogo variant="dark" />
        </div>
        <div>
          <strong>{titulo}</strong>
          <small>{subtitulo}</small>
        </div>
      </div>
      <div className="celular-chat">{children}</div>
    </div>
  );
}

const NAV_ITEMS = [
  { rota: '/envios', rotulo: 'Envios', icone: 'M4 6h16M4 12h16M4 18h10' },
  { rota: '/novo', rotulo: 'Novo envio', icone: 'M12 5v14M5 12h14' },
  {
    rota: '/clientes',
    rotulo: 'Clientes',
    icone: 'M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8',
  },
  { rota: '/automacao', rotulo: 'Automação', icone: 'M13 2L3 14h9l-1 8 10-12h-9l1-8z' },
  { rota: '/templates', rotulo: 'Mensagens', icone: 'M5 4h14v16l-7-4-7 4z' },
  {
    rota: '/canais',
    rotulo: 'Canais',
    icone: 'M4 20l1.5-4.5A8 8 0 1 1 9 19z',
  },
  {
    rota: '/uso-responsavel',
    rotulo: 'Uso responsável',
    icone: 'M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10z',
  },
];

/** Quantos números a lista flutuante mostra antes de resumir em "+N números". */
const NUMEROS_NA_LISTA = 6;

export function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const { user, loadingAuth, canal, regras, senders, refreshSenders, logout } = useApp();
  const [menuAberto, setMenuAberto] = useState(false);
  const [listaNumerosAberta, setListaNumerosAberta] = useState(false);
  const [compacta, setCompacta] = useState(false);
  const [temaEscuro, setTemaEscuro] = useState(false);
  const [navLoading, setNavLoading] = useState(false);
  const { showSplash, fadingOut } = useSplashGate(!loadingAuth && Boolean(user), 2200);

  useEffect(() => {
    try {
      const savedCompact = localStorage.getItem('recado_sidebar_compact') === '1';
      const savedDark = localStorage.getItem('recado_theme') === 'dark';
      setCompacta(savedCompact);
      setTemaEscuro(savedDark);
      document.documentElement.dataset.theme = savedDark ? 'dark' : 'light';
    } catch {
      // ignore storage restrictions
    }
    const onTheme = () => {
      setTemaEscuro(document.documentElement.dataset.theme === 'dark');
    };
    window.addEventListener('ar-theme-change', onTheme);
    return () => window.removeEventListener('ar-theme-change', onTheme);
  }, []);

  function toggleCompacta() {
    setCompacta((prev) => {
      const next = !prev;
      try {
        localStorage.setItem('recado_sidebar_compact', next ? '1' : '0');
      } catch {}
      return next;
    });
  }

  function toggleTema() {
    setTemaEscuro((prev) => {
      const next = !prev;
      document.documentElement.dataset.theme = next ? 'dark' : 'light';
      try {
        localStorage.setItem('recado_theme', next ? 'dark' : 'light');
      } catch {}
      window.dispatchEvent(new Event('ar-theme-change'));
      return next;
    });
  }

  useEffect(() => {
    setNavLoading(true);
    const t = window.setTimeout(() => setNavLoading(false), 380);
    return () => window.clearTimeout(t);
  }, [pathname]);

  useEffect(() => {
    if (!loadingAuth && !user) {
      router.replace('/login');
    }
  }, [loadingAuth, user, router]);

  useEffect(() => {
    setMenuAberto(false);
  }, [pathname]);

  useEscapeKey(() => setMenuAberto(false), menuAberto);
  useEscapeKey(() => setListaNumerosAberta(false), listaNumerosAberta);

  // O selo do menu acompanha quedas e pausas mesmo fora do dashboard.
  usePolling(refreshSenders, 60_000, Boolean(user) && !user?.trocarSenha);

  if (loadingAuth || !user) {
    return (
      <div className="login-palco">
        <BrandLoader size="lg" label="Carregando painel…" />
      </div>
    );
  }

  // Primeiro acesso (senha provisória): nada do painel aparece antes de definir a própria senha.
  if (user.trocarSenha) {
    return (
      <div className="login-palco">
        <ChangePasswordModal obrigatorio onClose={logout} />
      </div>
    );
  }

  const activeAutomations = regras.filter((r) => r.ativa).length;
  const health = sendersHealth(senders, Boolean(canal));
  const healthClass = SENDERS_LEVEL_CLASS[health.nivel];
  const numerosLista = senders ?? [];
  const userInitials =
    user.name
      .trim()
      .split(/\s+/)
      .slice(0, 2)
      .map((p) => p[0])
      .join('')
      .toUpperCase() || '?';

  return (
    <div className={`app${compacta ? ' compacta' : ''}`}>
      {navLoading && <div className="top-progress" aria-hidden="true" />}
      {showSplash && (
        <div className={`splash-overlay${fadingOut ? ' saindo' : ''}`}>
          <BrandLoader size="lg" label="Carregando painel…" />
        </div>
      )}
      <header className="barra-mobile">
        <button
          type="button"
          className="btn-menu-mobile"
          aria-label={menuAberto ? 'Fechar menu de navegação' : 'Abrir menu de navegação'}
          aria-expanded={menuAberto}
          onClick={() => setMenuAberto((v) => !v)}
        >
          <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="2">
            {menuAberto ? (
              <path d="M6 6l12 12M6 18L18 6" strokeLinecap="round" />
            ) : (
              <path d="M4 7h16M4 12h16M4 17h16" strokeLinecap="round" />
            )}
          </svg>
        </button>

        <div className="barra-mobile-marca">
          <div className="marca-logo menor">
            <BrandLogo variant="white" />
          </div>
          <strong>{brand.nome}</strong>
        </div>

        <Link
          href="/canais"
          className={`barra-mobile-status ${healthClass}`}
          aria-label={`${health.resumo}. Abrir canais de envio`}
        >
          <span className="ponto" />
          <span>{health.selo}</span>
        </Link>
      </header>

      {menuAberto && (
        <div
          className="menu-backdrop"
          aria-hidden="true"
          onClick={() => setMenuAberto(false)}
        />
      )}

      <aside className={`lateral ${menuAberto ? 'aberta' : ''}`}>
        <div className="marca">
          <div className="marca-logo">
            <BrandLogo variant="white" />
          </div>
          <div className="marca-texto">
            <strong>{brand.nome}</strong>
            <small>Mensagens transacionais</small>
          </div>
          <button
            type="button"
            className="btn-colapsar-menu"
            aria-label={compacta ? 'Expandir menu lateral' : 'Recolher menu lateral'}
            title={compacta ? 'Expandir menu' : 'Recolher menu'}
            onClick={toggleCompacta}
          >
            <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              {compacta ? <path d="M8 5l5 5-5 5" /> : <path d="M12 5l-5 5 5 5" />}
            </svg>
          </button>
          <button
            type="button"
            className="fechar-menu-mobile"
            aria-label="Fechar menu"
            onClick={() => setMenuAberto(false)}
          >
            ✕
          </button>
        </div>

        <span className="nav-titulo">Operação</span>

        <nav>
          {NAV_ITEMS.map((item) => {
            const active =
              pathname === item.rota ||
              (item.rota === '/envios' && pathname.startsWith('/envios/')) ||
              (item.rota === '/clientes' && pathname.startsWith('/clientes/'));
            if (item.rota === '/canais') {
              return (
                <div
                  key={item.rota}
                  className="nav-numeros"
                  onMouseEnter={() => setListaNumerosAberta(true)}
                  onMouseLeave={() => setListaNumerosAberta(false)}
                  onFocus={() => setListaNumerosAberta(true)}
                  onBlur={() => setListaNumerosAberta(false)}
                >
                  <Link
                    href={item.rota}
                    className={active ? 'ativo' : ''}
                    aria-describedby="nav-numeros-resumo"
                    onClick={() => setListaNumerosAberta(false)}
                  >
                    <span className="nav-icone">
                      <svg
                        viewBox="0 0 24 24"
                        width="18"
                        height="18"
                        fill="none"
                        stroke="currentColor"
                        strokeWidth="2"
                        strokeLinecap="round"
                        strokeLinejoin="round"
                        aria-hidden="true"
                      >
                        <path d={item.icone} />
                      </svg>
                      <span className={`st-ponto ${healthClass}`} aria-hidden="true" />
                    </span>
                    <span className="nav-rotulo">{item.rotulo}</span>
                    <span className={`nav-status ${healthClass}`}>
                      <span className={`st-ponto ${healthClass}`} aria-hidden="true" />
                      {health.selo}
                    </span>
                  </Link>
                  <div
                    id="nav-numeros-resumo"
                    role="tooltip"
                    className={`nav-numeros-pop${listaNumerosAberta ? ' aberto' : ''}`}
                  >
                    <strong>{health.resumo}</strong>
                    {health.detalhe && <small>{health.detalhe}</small>}
                    {numerosLista.length > 0 && (
                      <ul>
                        {numerosLista.slice(0, NUMEROS_NA_LISTA).map((n) => {
                          const linha = senderStatusLine(n);
                          return (
                            <li key={n.id}>
                              <span className={`st-ponto ${linha.tom}`} aria-hidden="true" />
                              <span className="num-nome">
                                <span>{n.nomeCaixa}</span>
                                <small>{senderPhoneLabel(n.numero)}</small>
                              </span>
                              <span className="num-det">{linha.detalhe}</span>
                            </li>
                          );
                        })}
                        {numerosLista.length > NUMEROS_NA_LISTA && (
                          <li className="num-mais">+{numerosLista.length - NUMEROS_NA_LISTA} números</li>
                        )}
                      </ul>
                    )}
                  </div>
                </div>
              );
            }
            return (
              <Link
                key={item.rota}
                href={item.rota}
                className={active ? 'ativo' : ''}
                title={compacta ? item.rotulo : undefined}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="18"
                  height="18"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d={item.icone} />
                </svg>
                <span className="nav-rotulo">{item.rotulo}</span>
                {item.rota === '/automacao' && activeAutomations > 0 && (
                  <span className="nav-badge">{activeAutomations}</span>
                )}
              </Link>
            );
          })}
        </nav>

        <div className="status-lateral">
          <div className={`usuario-rodape${pathname === '/conta' ? ' ativo' : ''}`}>
            <Link
              href="/conta"
              className="usuario-link"
              title="Minha conta"
              aria-label="Abrir minha conta"
            >
              <span className="usuario-iniciais">{userInitials}</span>
              <div className="usuario-meta">
                <span>{user.name}</span>
                <small>{user.role === 'admin' ? 'Administrador' : 'Operador'}</small>
              </div>
            </Link>
            <button
              type="button"
              className="btn-tema"
              onClick={toggleTema}
              title={temaEscuro ? 'Mudar para modo claro' : 'Mudar para modo escuro'}
              aria-label={temaEscuro ? 'Mudar para modo claro' : 'Mudar para modo escuro'}
            >
              {temaEscuro ? (
                <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <circle cx="10" cy="10" r="3.5" />
                  <path d="M10 2.5v1.8M10 15.7v1.8M4.7 4.7l1.3 1.3M14 14l1.3 1.3M2.5 10h1.8M15.7 10h1.8M4.7 15.3L6 14M14 6l1.3-1.3" strokeLinecap="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="1.9">
                  <path d="M16.5 11.8A6.5 6.5 0 0 1 8.2 3.5a6.5 6.5 0 1 0 8.3 8.3z" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              )}
            </button>
          </div>
        </div>
      </aside>

      <main>{children}</main>
    </div>
  );
}
