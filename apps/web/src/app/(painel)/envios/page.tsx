'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useApp } from '@/context/AppContext';
import { usePolling } from '@/hooks/usePolling';
import { brand } from '@/lib/brand';
import { CADENCE_CONFIG } from '@recado/shared';
import {
  campaignIsActive,
  CampaignListResponse,
  CampaignSummary,
  fetchCampaigns,
  setCampaignPaused,
} from '@/lib/campaigns';
import { SENDERS_LEVEL_CLASS, senderStatusLine, sendersHealth } from '@/lib/senders';
import {
  ChannelBadge,
  computeCampaignStats,
  EmptyState,
  formatDateTime,
  PageHeader,
  percent,
  ProgressBar,
} from '@/components/UiHelpers';
import { AnimatedNumber, SpotlightKpi } from '@/components/SpotlightKpi';
import { useToast } from '@/components/Toast';

const PAGE_SIZE = 50;
/** Números listados no radar antes de resumir em "+N números". */
const RADAR_NUMEROS = 4;
const POLL_MS = 5000;

type CampaignFilter = 'todos' | 'ativos' | 'agendados' | 'concluidos';

function classifyCampaign(c: CampaignSummary, now: number): 'ativos' | 'agendados' | 'concluidos' {
  if (c.agendadaPara && c.agendadaPara > now) return 'agendados';
  const stats = computeCampaignStats(c);
  if (stats.pendentes > 0) return 'ativos';
  return 'concluidos';
}

export default function DisparosPage() {
  const router = useRouter();
  const toast = useToast();
  const { templates, canal, regras, pausas, senders, pollWhatsappStatus } = useApp();
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CampaignListResponse | null>(null);
  const [loadError, setLoadError] = useState('');
  const [filter, setFilter] = useState<CampaignFilter>('todos');
  const [search, setSearch] = useState('');
  const [togglingId, setTogglingId] = useState<string | null>(null);

  const load = useCallback(async () => {
    const res = await fetchCampaigns(page, PAGE_SIZE);
    setData(res);
    setLoadError('');
  }, [page]);

  async function handleTogglePause(e: React.MouseEvent, c: CampaignSummary) {
    e.stopPropagation();
    if (togglingId) return;
    setTogglingId(c.id);
    try {
      await setCampaignPaused(c.id, !c.pausada);
      toast.success(c.pausada ? 'Envio retomado!' : 'Envio pausado.');
      await load();
    } catch (err) {
      setLoadError((err as Error).message);
      toast.error((err as Error).message);
    } finally {
      setTogglingId(null);
    }
  }

  useEffect(() => {
    load().catch((err: Error) => setLoadError(err.message));
  }, [load]);

  // Avisos dos números (pausa automática, desconexão) e a lista de números chegam por aqui.
  usePolling(pollWhatsappStatus, 30_000, true);

  const campanhas = data?.campanhas ?? [];
  const now = Date.now();
  usePolling(load, POLL_MS, campanhas.some((c) => campaignIsActive(c, now)));

  const health = sendersHealth(senders, Boolean(canal));
  const healthClass = SENDERS_LEVEL_CLASS[health.nivel];
  const connected = health.nivel !== 'sem_numero';
  const numeros = senders ?? [];
  const numerosLigados = numeros.filter((s) => s.ativo);
  const unico = numerosLigados.length === 1 ? numerosLigados[0] : null;
  const ritmo = unico?.cadenciaPadrao ?? canal?.cadenciaPadrao ?? 'segura';
  const activeAutomations = regras.filter((r) => r.ativa).length;

  const activeStats = computeCampaignStats({ stats: data?.resumo.ativos ?? { total: 0 } });
  const deliveryRate = percent(activeStats.entregues, activeStats.total);
  const readRate = percent(activeStats.lidos, activeStats.entregues);
  const replyRate = percent(activeStats.respondido, activeStats.entregues);
  const scheduledMsgCount = data?.resumo.agendadas.mensagens ?? 0;
  const scheduledCount = data?.resumo.agendadas.envios ?? 0;
  const totalPages = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const sentTodayTotal = numeros.reduce((sum, s) => sum + (s.enviadasHoje ?? 0), 0);

  const countsByFilter = useMemo(() => {
    const counts = { todos: campanhas.length, ativos: 0, agendados: 0, concluidos: 0 };
    const refNow = Date.now();
    for (const c of campanhas) {
      counts[classifyCampaign(c, refNow)]++;
    }
    return counts;
  }, [campanhas]);

  const filteredCampanhas = useMemo(() => {
    const q = search.trim().toLowerCase();
    const refNow = Date.now();
    return campanhas.filter((c) => {
      if (filter !== 'todos' && classifyCampaign(c, refNow) !== filter) return false;
      if (!q) return true;
      const tplTitle = templates.find((t) => t.nome === c.template)?.titulo ?? '';
      return (
        c.nome.toLowerCase().includes(q) ||
        c.origem.toLowerCase().includes(q) ||
        tplTitle.toLowerCase().includes(q) ||
        c.template.toLowerCase().includes(q)
      );
    });
  }, [campanhas, filter, search, templates]);

  const liveSendingCount = useMemo(
    () =>
      campanhas.filter(
        (c) => !c.pausada && !(c.agendadaPara && c.agendadaPara > now) && computeCampaignStats(c).pendentes > 0
      ).length,
    [campanhas, now]
  );

  const isLoading = data === null && !loadError;

  return (
    <div className="tela">
      <div className="cabecalho-eyebrow-linha">
        <div className="cabecalho-eyebrow">{brand.nome} · Painel de envios</div>
        {liveSendingCount > 0 && (
          <span className="live-badge" role="status" aria-live="polite">
            <span className="live-dot" aria-hidden="true" />
            Ao vivo · {liveSendingCount} {liveSendingCount === 1 ? 'envio enviando' : 'envios enviando'}
          </span>
        )}
      </div>

      <PageHeader
        titulo="Envios"
        sub="Acompanhe seus envios ativos, mensagens agendadas por check-in/check-out e respostas dos clientes."
        acoes={
          <>
            <Link className="btn-sec" href="/automacao">
              Automação ({activeAutomations} {activeAutomations === 1 ? 'ativa' : 'ativas'})
            </Link>
            <Link className="btn" href="/novo">
              + Novo envio
            </Link>
          </>
        }
      />

      {pausas.map((p) => (
        <p key={p.id} className="tag-aviso bloco" role="status">
          <b>{p.nome}:</b> {p.motivo}{' '}
          <Link className="link" href="/canais">
            Ver números
          </Link>
        </p>
      ))}

      {loadError && (
        <p className="tag-erro bloco" role="alert">
          Não foi possível carregar os envios: {loadError}
        </p>
      )}

      {!connected && (
        <div className="banner-cta">
          <div className="banner-cta-info">
            <div className="banner-cta-icone">
              <svg
                viewBox="0 0 24 24"
                width="22"
                height="22"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect x="3" y="3" width="7" height="7" rx="1" />
                <rect x="14" y="3" width="7" height="7" rx="1" />
                <rect x="3" y="14" width="7" height="7" rx="1" />
                <path d="M14 14h3v3h-3zM18 18h3v3h-3zM14 20h2" strokeLinecap="round" />
              </svg>
            </div>
            <div>
              <strong>Conecte um canal de envio</strong>
              <span>Ligue uma caixa do Chatwoot (Cloud API) ou o canal de demonstração.</span>
            </div>
          </div>
          <Link className="btn" href="/canais">
            Configurar canal →
          </Link>
        </div>
      )}

      <p className="muted pequeno" style={{ margin: '0 0 8px' }}>
        Indicadores dos envios criados nos últimos 30 dias e dos agendados.
      </p>
      <section className="kpis">
        <SpotlightKpi className="destaque">
          <div className="kpi-grande-topo">
            <span>Agendadas (Check-in / Out)</span>
            <div className="kpi-icone">
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <rect x="3" y="4" width="18" height="18" rx="2" />
                <path d="M16 2v4M8 2v4M3 10h18" strokeLinecap="round" />
              </svg>
            </div>
          </div>
          <b>
            <AnimatedNumber value={scheduledMsgCount} />
          </b>
          <small>
            {scheduledCount}{' '}
            {scheduledCount === 1 ? 'envio programado' : 'envios programados'}
          </small>
        </SpotlightKpi>

        <SpotlightKpi>
          <div className="kpi-grande-topo">
            <span>Entregues ao cliente</span>
            <div className="kpi-icone">
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M20 6L9 17l-5-5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            </div>
          </div>
          <b>
            <AnimatedNumber value={deliveryRate} suffix="%" format={false} />
          </b>
          <div className="kpi-trilha">
            <span style={{ width: `${deliveryRate}%` }} />
          </div>
          <small>
            {activeStats.entregues.toLocaleString('pt-BR')} de{' '}
            {activeStats.total.toLocaleString('pt-BR')} enviadas
          </small>
        </SpotlightKpi>

        <SpotlightKpi>
          <div className="kpi-grande-topo">
            <span>Lidas pelos clientes</span>
            <div className="kpi-icone">
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path d="M1 12s4-7 11-7 11 7 11 7-4 7-11 7S1 12 1 12z" />
                <circle cx="12" cy="12" r="3" />
              </svg>
            </div>
          </div>
          <b>
            <AnimatedNumber value={readRate} suffix="%" format={false} />
          </b>
          <div className="kpi-trilha">
            <span style={{ width: `${readRate}%`, background: 'var(--s-lido)' }} />
          </div>
          <small>{activeStats.lidos.toLocaleString('pt-BR')} visualizaram</small>
        </SpotlightKpi>

        <SpotlightKpi>
          <div className="kpi-grande-topo">
            <span>Respostas recebidas</span>
            <div className="kpi-icone">
              <svg
                viewBox="0 0 24 24"
                width="16"
                height="16"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path
                  d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
          </div>
          <b>
            <AnimatedNumber value={activeStats.respondido} />
          </b>
          <small>{activeStats.falhou} números sem entrega</small>
        </SpotlightKpi>
      </section>

      <section className="dash-grid" aria-label="Resumo operacional">
        <div className="cartao dash-funil">
          <div className="dash-card-topo">
            <div>
              <h2>Funil de engajamento</h2>
              <span className="muted pequeno">Desempenho acumulado das mensagens recentes</span>
            </div>
            <span className="dash-pill-neutro">Últimos 30 dias</span>
          </div>

          <div className="funil-lista">
            {[
              {
                rotulo: 'Enviadas',
                valor: activeStats.total,
                pct: activeStats.total > 0 ? 100 : 0,
                cor: 'linear-gradient(90deg, #18181b 0%, #3f3f46 100%)',
              },
              {
                rotulo: 'Entregues ao cliente',
                valor: activeStats.entregues,
                pct: deliveryRate,
                cor: 'linear-gradient(90deg, #f6b93b 0%, #ea9a0f 100%)',
              },
              {
                rotulo: 'Lidas pelos clientes',
                valor: activeStats.lidos,
                pct: percent(activeStats.lidos, activeStats.total),
                cor: 'linear-gradient(90deg, #22c55e 0%, #15803d 100%)',
              },
              {
                rotulo: 'Respondidas',
                valor: activeStats.respondido,
                pct: percent(activeStats.respondido, activeStats.total),
                cor: 'linear-gradient(90deg, #3b82f6 0%, #2563eb 100%)',
              },
            ].map((etapa) => (
              <div key={etapa.rotulo} className="funil-item">
                <div className="funil-meta">
                  <span>{etapa.rotulo}</span>
                  <strong>
                    {etapa.valor.toLocaleString('pt-BR')}{' '}
                    <small className="muted">({etapa.pct}%)</small>
                  </strong>
                </div>
                <div className="funil-trilha">
                  <span
                    className="funil-barra"
                    style={{
                      width: `${Math.max(etapa.valor > 0 ? 4 : 0, etapa.pct)}%`,
                      background: etapa.cor,
                    }}
                  />
                </div>
              </div>
            ))}
          </div>

          <div className="funil-rodape">
            <div>
              <small className="muted">Taxa de resposta</small>
              <strong>{replyRate}%</strong>
            </div>
            <div>
              <small className="muted">Na fila agora</small>
              <strong>{activeStats.pendentes.toLocaleString('pt-BR')}</strong>
            </div>
            <div>
              <small className="muted">Sem entrega</small>
              <strong style={{ color: activeStats.falhou > 0 ? 'var(--erro)' : 'var(--ok)' }}>
                {activeStats.falhou === 0 ? '0 falhas' : `${activeStats.falhou} falhas`}
              </strong>
            </div>
          </div>
        </div>

        <div className="cartao dash-radar">
          <div className="dash-card-topo">
            <div>
              <h2>Radar da operação</h2>
              <span className="muted pequeno">Conexão, automações e atalhos</span>
            </div>
            <Link href="/canais" className="link pequeno">
              Gerenciar →
            </Link>
          </div>

          <Link href="/canais" className={`radar-status ${healthClass}`}>
            <span className={`radar-ponto ${healthClass}`} />
            <div className="radar-status-texto">
              <strong>{health.resumo}</strong>
              <small>
                {connected
                  ? health.detalhe ||
                    `${unico?.numero || canal?.numero || 'Número principal'} · Ritmo ${
                      CADENCE_CONFIG[ritmo].rotulo.split(' (')[0]
                    }`
                  : 'Configure um canal para iniciar os envios'}
              </small>
            </div>
            {connected && (
              <span className="radar-hoje">
                <b>{sentTodayTotal.toLocaleString('pt-BR')}</b>
                <small>hoje</small>
              </span>
            )}
          </Link>

          {numeros.length > 1 && (
            <ul className="radar-numeros" aria-label="Situação de cada número">
              {numeros.slice(0, RADAR_NUMEROS).map((n) => {
                const linha = senderStatusLine(n);
                return (
                  <li key={n.id}>
                    <span className={`st-ponto ${linha.tom}`} aria-hidden="true" />
                    <span className="radar-num-nome">{n.nomeCaixa}</span>
                    <span className={`radar-num-det ${linha.tom}`}>{linha.detalhe}</span>
                  </li>
                );
              })}
              {numeros.length > RADAR_NUMEROS && (
                <li className="radar-num-mais">
                  <Link href="/canais" className="link pequeno">
                    +{numeros.length - RADAR_NUMEROS} números →
                  </Link>
                </li>
              )}
            </ul>
          )}

          <div className="radar-bloco">
            <div className="radar-bloco-topo">
              <span>Automações da estadia</span>
              <Link href="/automacao" className="link pequeno">
                Ajustar
              </Link>
            </div>
            <div className="radar-regras">
              {regras.map((r) => (
                <Link key={r.id} href="/automacao" className="radar-regra-pill">
                  <span className={`radar-regra-dot ${r.ativa ? 'on' : ''}`} />
                  <span className="radar-regra-nome">{r.titulo}</span>
                  <small className="muted">{r.ativa ? r.horario : 'Pausada'}</small>
                </Link>
              ))}
            </div>
          </div>

          <div className="radar-atalhos">
            <Link href="/novo" className="radar-atalho">
              <span>+</span> Subir lista
            </Link>
            <Link href="/clientes" className="radar-atalho">
              Clientes
            </Link>
            <Link href="/templates" className="radar-atalho">
              Mensagens
            </Link>
          </div>
        </div>
      </section>

      <section className="cartao sem-pad">
        <div className="cartao-topo" style={{ flexWrap: 'wrap' }}>
          <div>
            <h2>Envios e agendamentos</h2>
            <span className="muted pequeno">Clique em qualquer linha para acompanhar cada cliente</span>
          </div>
          {campanhas.length > 0 && (
            <input
              className="busca"
              type="search"
              placeholder="Buscar envio ou mensagem…"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
            />
          )}
        </div>

        {campanhas.length > 0 && (
          <div className="barra-filtros" style={{ paddingTop: 10, paddingBottom: 10 }}>
            <div className="abas">
              {(
                [
                  ['todos', `Todos (${countsByFilter.todos})`],
                  ['ativos', `Em fila / enviando (${countsByFilter.ativos})`],
                  ['agendados', `Agendados (${countsByFilter.agendados})`],
                  ['concluidos', `Concluídos (${countsByFilter.concluidos})`],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  className={filter === key ? 'ativo' : ''}
                  onClick={() => setFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>
        )}

        {isLoading ? (
          <div style={{ padding: '18px 22px', display: 'flex', flexDirection: 'column', gap: 14 }}>
            {[0, 1, 2, 3].map((idx) => (
              <div
                key={idx}
                className="skeleton-linha"
                style={{ height: 42, borderRadius: 12 }}
              />
            ))}
          </div>
        ) : campanhas.length === 0 ? (
          <EmptyState
            icone={
              <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" strokeWidth="2">
                <path d="M22 2L11 13M22 2l-7 20-4-9-9-4 20-7z" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
            }
            titulo="Nenhum envio realizado ainda"
            descricao="Suba sua planilha do Excel, CSV ou lista de clientes para agendar seu primeiro envio."
            acao={
              <Link className="btn" href="/novo">
                + Criar primeiro envio
              </Link>
            }
          />
        ) : filteredCampanhas.length === 0 ? (
          <EmptyState
            titulo="Nenhum envio encontrado"
            descricao="Não há envios que correspondam ao filtro ou termo buscado."
            acao={
              <button
                type="button"
                className="btn-sec"
                onClick={() => {
                  setFilter('todos');
                  setSearch('');
                }}
              >
                Limpar filtros
              </button>
            }
          />
        ) : (
          <div className="tabela-rolagem" style={{ maxHeight: 'none' }}>
            <table className="tabela tabela-campanhas">
              <thead>
                <tr>
                  <th>Envio</th>
                  <th>Mensagem</th>
                  <th>Quando</th>
                  <th>Andamento</th>
                  <th className="num">Entregues</th>
                  <th className="num">Lidas</th>
                  <th className="num">Respostas</th>
                  <th className="col-hover-acoes" aria-label="Ações rápidas" />
                </tr>
              </thead>
              <tbody>
                {filteredCampanhas.map((c) => {
                  const stats = computeCampaignStats(c);
                  const isScheduled = Boolean(c.agendadaPara && c.agendadaPara > now);
                  const isSending = stats.pendentes > 0;
                  const isLiveRow = isSending && !c.pausada && !isScheduled;
                  const tpl = templates.find((t) => t.nome === c.template);

                  return (
                    <tr
                      key={c.id}
                      className={`clicavel linha-campanha${isLiveRow ? ' linha-ativa' : ''}`}
                      onClick={() => router.push(`/envios/${c.id}`)}
                    >
                      <td>
                        <strong>{c.nome}</strong>
                        <div
                          style={{
                            display: 'flex',
                            alignItems: 'center',
                            gap: 6,
                            marginTop: 4,
                            flexWrap: 'wrap',
                          }}
                        >
                          <small className="muted">{stats.total} clientes</small>
                          <ChannelBadge canal={c.canal ?? 'chatwoot'} />
                          {c.tipoAutomacao === 'boas_vindas' && (
                            <span className="selo selo-respondido">Pré-check-in</span>
                          )}
                          {c.tipoAutomacao === 'volte_sempre' && (
                            <span className="selo selo-lido">Pós-check-out</span>
                          )}
                          {c.tipoAutomacao === 'jornada' && (
                            <span className="selo selo-respondido">Check-in e check-out</span>
                          )}
                        </div>
                      </td>
                      <td>{tpl?.titulo ?? c.template}</td>
                      <td>
                        {isScheduled && c.agendadaPara ? (
                          <span className="selo selo-agendado">
                            A partir de {formatDateTime(c.agendadaPara)}
                          </span>
                        ) : (
                          formatDateTime(c.criadaEm)
                        )}
                      </td>
                      <td style={{ minWidth: 165 }}>
                        <ProgressBar campaign={c} live={isLiveRow} />
                        {c.pausada && stats.pendentes > 0 ? (
                          <small className="muted">pausado pelo operador</small>
                        ) : isScheduled ? (
                          <small className="muted">aguardando data programada</small>
                        ) : (
                          isSending && (
                            <small className="live-inline">
                              <span className="live-dot menor" aria-hidden="true" />
                              Ao vivo · {stats.total - stats.pendentes}/{stats.total}
                            </small>
                          )
                        )}
                      </td>
                      <td className="num">
                        {isScheduled ? '—' : `${percent(stats.entregues, stats.total)}%`}
                      </td>
                      <td className="num">
                        {isScheduled ? '—' : `${percent(stats.lidos, stats.total)}%`}
                      </td>
                      <td className="num">{isScheduled ? '—' : stats.respondido}</td>
                      <td className="col-hover-acoes">
                        <div className="linha-hover-acoes">
                          {isSending && !isScheduled && (
                            <button
                              type="button"
                              className="btn-hover-acao"
                              disabled={togglingId === c.id}
                              onClick={(e) => void handleTogglePause(e, c)}
                              title={c.pausada ? 'Retomar envio' : 'Pausar envio'}
                            >
                              {togglingId === c.id ? '…' : c.pausada ? 'Retomar' : 'Pausar'}
                            </button>
                          )}
                          <button
                            type="button"
                            className="btn-hover-acao primario"
                            onClick={(e) => {
                              e.stopPropagation();
                              router.push(`/envios/${c.id}`);
                            }}
                            title="Abrir detalhes do envio"
                          >
                            Abrir →
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
            <div className="legenda-status" aria-label="Legenda da barra de andamento">
              <span><i className="leg-dot leg-enviado" /> Enviado</span>
              <span><i className="leg-dot leg-entregue" /> Entregue</span>
              <span><i className="leg-dot leg-lido" /> Lido</span>
              <span><i className="leg-dot leg-respondido" /> Respondido</span>
              <span><i className="leg-dot leg-falhou" /> Falha</span>
            </div>
          </div>
        )}

        {totalPages > 1 && (
          <div className="paginacao">
            <button
              type="button"
              className="btn-sec"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              ← Mais recentes
            </button>
            <span className="muted pequeno">
              Página {page} de {totalPages} · {data?.total.toLocaleString('pt-BR')} envios
            </span>
            <button
              type="button"
              className="btn-sec"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Mais antigos →
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
