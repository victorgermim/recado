'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import {
  formatPhone,
  interpolateMessage,
  isWithinSendWindow,
  MESSAGE_STATUS_LABELS,
  MessageStatus,
} from '@recado/shared';
import { useApp } from '@/context/AppContext';
import { usePolling } from '@/hooks/usePolling';
import { ConfirmButton } from '@/components/ConfirmButton';
import {
  campaignIsActive,
  cancelCampaign,
  CampaignDetailResponse,
  deleteCampaign,
  downloadCampaignReport,
  fetchCampaignDetail,
  sendMessageNow,
  setCampaignPaused,
  syncCampaignStatus,
} from '@/lib/campaigns';
import { fetchSenders, SENDER_SITUATION_LABELS, SenderItem, senderSituation } from '@/lib/senders';
import {
  ChannelBadge,
  computeCampaignStats,
  formatDateTime,
  PageHeader,
  percent,
  PhonePreview,
  ProgressBar,
  StatusBadge,
  useEscapeKey,
  WhatsAppBubble,
} from '@/components/UiHelpers';

const PAGE_SIZE = 100;
const POLL_MS = 5000;

type FilterTab = 'todos' | MessageStatus;

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/);
  return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? parts[0]?.[1] ?? '')).toUpperCase() || 'PA';
}

export default function DisparoDetalhePage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const { templates, reenviarFalhas, iniciarAgendadaAgora, isAdmin, appConfig } = useApp();

  const [filterStatus, setFilterStatus] = useState<FilterTab>('todos');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [data, setData] = useState<CampaignDetailResponse | null>(null);
  const [notFound, setNotFound] = useState(false);
  const [selectedMsgId, setSelectedMsgId] = useState<string | null>(null);
  const [notice, setNotice] = useState('');
  const [numeros, setNumeros] = useState<SenderItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [autoSyncedId, setAutoSyncedId] = useState<string | null>(null);

  useEffect(() => {
    fetchSenders()
      .then((res) => setNumeros(res.numeros))
      .catch(() => setNumeros([]));
  }, []);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search), 300);
    return () => clearTimeout(t);
  }, [search]);

  useEffect(() => {
    setPage(1);
  }, [filterStatus, debouncedSearch]);

  const load = useCallback(async () => {
    try {
      const res = await fetchCampaignDetail(params.id, {
        status: filterStatus,
        q: debouncedSearch,
        page,
        limit: PAGE_SIZE,
      });
      setData(res);
      setNotFound(false);
    } catch (err) {
      if ((err as { status?: number }).status === 404) setNotFound(true);
      else throw err;
    }
  }, [params.id, filterStatus, debouncedSearch, page]);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  const campaign = data?.campanha;
  usePolling(load, POLL_MS, Boolean(campaign && campaignIsActive(campaign)));
  useEscapeKey(() => setSelectedMsgId(null), Boolean(selectedMsgId));

  // Ao abrir um envio real com mensagens enviadas/entregues/incertas, sincroniza leituras direto no provedor do canal.
  useEffect(() => {
    if (!campaign || autoSyncedId === campaign.id) return;
    const temParaConferir =
      (campaign.stats.enviado ?? 0) + (campaign.stats.entregue ?? 0) + (campaign.stats.incerto ?? 0) > 0;
    if (!temParaConferir) return;
    setAutoSyncedId(campaign.id);
    syncCampaignStatus(campaign.id)
      .then((res) => {
        if (res.atualizadas > 0) void load();
      })
      .catch(() => {});
  }, [campaign, autoSyncedId, load]);

  if (notFound) {
    return (
      <div className="tela">
        <PageHeader titulo="Envio não encontrado" />
        <Link className="link" href="/envios">
          ← Voltar para os envios
        </Link>
      </div>
    );
  }

  if (!campaign || !data) {
    return (
      <div className="tela">
        <Link className="link voltar" href="/envios">
          ← Voltar para envios
        </Link>
        <p className="muted">Carregando envio…</p>
      </div>
    );
  }

  const tpl = templates.find((t) => t.nome === campaign.template);
  const bodyTemplate = campaign.corpoCustomizado || tpl?.corpo || '';
  const stats = computeCampaignStats(campaign);
  const isScheduled = Boolean(campaign.agendadaPara && campaign.agendadaPara > Date.now());
  const temEnvioFuturo = Boolean(campaign.proximoEnvioEm && campaign.proximoEnvioEm > Date.now());
  const aguardandoFuturo = Boolean(campaign.aguardandoAgendamento && campaign.proximoEnvioEm);
  const adiantaveisBv = campaign.adiantaveis?.boas_vindas ?? 0;
  const adiantaveisVs = campaign.adiantaveis?.volte_sempre ?? 0;
  const janela = appConfig.janelaEnvio;
  const foraDaJanela = Boolean(janela) && !isWithinSendWindow(new Date(), janela, appConfig.fuso);
  const numeroEscolhido = campaign.senderId ? numeros.find((n) => n.id === campaign.senderId) : undefined;
  const situacaoNumero = numeroEscolhido ? senderSituation(numeroEscolhido) : undefined;
  const hasPerPassengerSchedule = campaign.temAgendamentoIndividual;
  const failureReasons = campaign.falhas;
  const messages = data.mensagens;
  const totalPages = Math.max(1, Math.ceil(data.totalFiltrado / PAGE_SIZE));
  const selectedMsg = messages.find((m) => m.id === selectedMsgId);

  async function handleDownload() {
    if (!campaign) return;
    try {
      await downloadCampaignReport(campaign.id, campaign.nome);
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  async function handleSyncStatus() {
    if (!campaign) return;
    setSyncing(true);
    try {
      const res = await syncCampaignStatus(campaign.id);
      await load();
      setNotice(
        res.atualizadas > 0
          ? `${res.atualizadas} ${res.atualizadas === 1 ? 'status atualizado' : 'status atualizados'} com base no Chatwoot.`
          : 'Tudo em dia: nenhum novo evento de entrega ou leitura pendente no Chatwoot.'
      );
    } catch (err) {
      setNotice((err as Error).message);
    } finally {
      setSyncing(false);
    }
  }

  async function handleRetryFailed() {
    if (!campaign) return;
    const count = await reenviarFalhas(campaign.id);
    await load();
    setNotice(
      count
        ? `${count} ${count === 1 ? 'mensagem voltou' : 'mensagens voltaram'} para a fila de envio.`
        : 'Os números restantes não possuem WhatsApp ativo.'
    );
  }

  async function handleTogglePause() {
    if (!campaign) return;
    await setCampaignPaused(campaign.id, !campaign.pausada);
    await load();
    setNotice(
      campaign.pausada
        ? 'Envio retomado: a fila volta a andar no ritmo de cada número.'
        : 'Envio pausado: nada mais sai até você retomar.'
    );
  }

  async function handleStartNow(tipo?: 'boas_vindas' | 'volte_sempre') {
    if (!campaign) return;
    await iniciarAgendadaAgora(campaign.id, tipo);
    await load();
    const label =
      tipo === 'boas_vindas'
        ? 'Boas-vindas liberadas'
        : tipo === 'volte_sempre'
        ? 'Mensagens de volte sempre liberadas'
        : 'Envio liberado';
    setNotice(`${label}: entram na fila agora, respeitando o horário e o ritmo de cada número.`);
  }

  async function handleSendOneNow(id: string) {
    try {
      await sendMessageNow(id);
      await load();
      setNotice(
        foraDaJanela && janela
          ? `Mensagem adiantada: sai primeiro quando o horário de envio abrir (${janela.inicio}).`
          : 'Mensagem adiantada: ela sai à frente da fila, no ritmo do número.'
      );
    } catch (err) {
      setNotice((err as Error).message);
    }
  }

  async function handleCancel() {
    if (!campaign) return;
    const res = await cancelCampaign(campaign.id);
    await load();
    setNotice(
      `${res.cancelados} ${res.cancelados === 1 ? 'mensagem cancelada' : 'mensagens canceladas'}. O que já tinha saído continua no histórico.`
    );
  }

  async function handleDelete() {
    if (!campaign) return;
    await deleteCampaign(campaign.id);
    router.push('/envios');
  }

  const funnel = [
    { k: 'Enviadas', v: stats.enviados, de: stats.total },
    { k: 'Entregues', v: stats.entregues, de: stats.total },
    { k: 'Lidas', v: stats.lidos, de: stats.total },
    { k: 'Respondidas', v: stats.respondido, de: stats.total },
  ];

  const tabs: FilterTab[] = ['todos', 'respondido', 'lido', 'entregue', 'falhou', 'na_fila'];
  if (stats.incerto > 0) tabs.push('incerto');
  if (stats.cancelado > 0) tabs.push('cancelado');

  const legend: MessageStatus[] = ['respondido', 'lido', 'entregue', 'enviado', 'falhou', 'na_fila'];
  if (stats.enviando > 0) legend.push('enviando');
  if (stats.incerto > 0) legend.push('incerto');
  if (stats.cancelado > 0) legend.push('cancelado');

  return (
    <div className="tela">
      <Link className="link voltar" href="/envios">
        ← Voltar para envios
      </Link>

      <PageHeader
        titulo={campaign.nome}
        acoes={
          <>
            <button type="button" className="btn-sec" onClick={handleDownload}>
              Baixar relatório
            </button>
            {
              stats.enviado + stats.entregue + stats.incerto > 0 && (
                <button
                  type="button"
                  className="btn-sec"
                  disabled={syncing}
                  onClick={() => void handleSyncStatus()}
                >
                  {syncing ? 'Sincronizando…' : 'Atualizar leituras'}
                </button>
              )}
            {campaign.tipoAutomacao === 'jornada' ? (
              <>
                {adiantaveisBv > 0 && (
                  <ConfirmButton
                    className="btn"
                    label="Adiantar boas-vindas"
                    confirmLabel={`Enviar boas-vindas agora para ${adiantaveisBv} ${adiantaveisBv === 1 ? 'cliente' : 'clientes'}`}
                    onConfirm={() => handleStartNow('boas_vindas')}
                  />
                )}
                {adiantaveisVs > 0 && (
                  <ConfirmButton
                    className="btn-sec"
                    label="Adiantar volte sempre"
                    confirmLabel={`Enviar volte sempre agora para ${adiantaveisVs} ${adiantaveisVs === 1 ? 'cliente' : 'clientes'}`}
                    onConfirm={() => handleStartNow('volte_sempre')}
                  />
                )}
              </>
            ) : (
              (isScheduled || temEnvioFuturo) &&
              stats.na_fila > 0 && (
                <ConfirmButton
                  className="btn"
                  label="Começar agora"
                  confirmLabel={`Enviar agora para ${stats.na_fila} ${stats.na_fila === 1 ? 'cliente' : 'clientes'}`}
                  onConfirm={() => handleStartNow()}
                />
              )
            )}
            {stats.pendentes > 0 && (
              <button type="button" className="btn-sec" onClick={handleTogglePause}>
                {campaign.pausada ? 'Retomar envio' : 'Pausar envio'}
              </button>
            )}
            {!isScheduled && stats.falhou > 0 && (
              <button type="button" className="btn" onClick={handleRetryFailed}>
                Reenviar pendentes
              </button>
            )}
            {stats.na_fila > 0 && (
              <ConfirmButton
                label="Cancelar envios restantes"
                confirmLabel={`Cancelar ${stats.na_fila} ${stats.na_fila === 1 ? 'mensagem' : 'mensagens'}`}
                danger
                onConfirm={handleCancel}
              />
            )}
            {isAdmin && (
              <ConfirmButton
                label="Excluir envio"
                confirmLabel="Excluir de vez, com o histórico"
                danger
                onConfirm={handleDelete}
              />
            )}
          </>
        }
      />

      <div
        style={{
          display: 'inline-flex',
          alignItems: 'center',
          gap: 8,
          flexWrap: 'wrap',
          marginTop: -14,
          marginBottom: 18,
        }}
      >
        <ChannelBadge canal={campaign.canal ?? 'chatwoot'} />
        {numeroEscolhido && <span className="selo selo-enviado">Enviar por: {numeroEscolhido.nomeCaixa}</span>}
        {campaign.tipoAutomacao === 'boas_vindas' && (
          <span className="selo selo-respondido">Automático · Pré-check-in</span>
        )}
        {campaign.tipoAutomacao === 'volte_sempre' && (
          <span className="selo selo-lido">Automático · Pós-check-out</span>
        )}
        {campaign.tipoAutomacao === 'jornada' && (
          <span className="selo selo-respondido">Automático · Boas-vindas e volte sempre</span>
        )}
        <span className="muted">
          {campaign.tipoAutomacao === 'jornada' ? 'Cada cliente na data do seu check-in/check-out' : tpl?.titulo ?? campaign.template}
        </span>
      </div>

      {numeroEscolhido && situacaoNumero !== 'enviando' && stats.pendentes > 0 && (
        <p className="tag-aviso bloco" role="status">
          <b>{numeroEscolhido.nomeCaixa}</b>, o número escolhido para este envio, está{' '}
          {SENDER_SITUATION_LABELS[situacaoNumero!].toLowerCase()}. As mensagens esperam na fila até ele voltar.
        </p>
      )}

      {notice && (
        <p className="tag-ok bloco" style={{ cursor: 'pointer' }} onClick={() => setNotice('')}>
          {notice}
        </p>
      )}

      {isScheduled && campaign.agendadaPara && (
        <p className="tag-aviso bloco">
          Programado para começar a partir de <b>{formatDateTime(campaign.agendadaPara)}</b>{' '}
          conforme a data de cada cliente.{' '}
          {campaign.tipoAutomacao === 'jornada'
            ? 'Para antecipar uma etapa sem mexer na outra, use Adiantar boas-vindas ou Adiantar volte sempre.'
            : 'Para antecipar, use Começar agora: o envio é real, para todos os clientes da lista.'}
        </p>
      )}

      {!isScheduled && !campaign.pausada && aguardandoFuturo && campaign.proximoEnvioEm && (
        <p className="tag-aviso bloco" role="status">
          <b>Agendado · aguardando os próximos horários.</b> Nenhum envio pendente para agora — o próximo sai em{' '}
          <b>{formatDateTime(campaign.proximoEnvioEm)}</b>.
        </p>
      )}

      {!isScheduled && !campaign.pausada && !aguardandoFuturo && stats.pendentes > 0 && foraDaJanela && janela && (
        <p className="tag-aviso bloco" role="status">
          <b>Fora do horário de envio.</b> As mensagens esperam na fila e voltam a sair às{' '}
          <b>{janela.inicio}</b> (horário de envio: {janela.inicio} às {janela.fim}).
        </p>
      )}

      {campaign.pausada && stats.pendentes > 0 && (
        <p className="tag-aviso bloco" role="status">
          <b>Envio pausado.</b> {stats.pendentes}{' '}
          {stats.pendentes === 1 ? 'mensagem continua' : 'mensagens continuam'} na fila esperando você
          retomar.
        </p>
      )}

      {stats.incerto > 0 && (
        <p className="tag-aviso bloco">
          <b>{stats.incerto}</b>{' '}
          {stats.incerto === 1 ? 'mensagem ficou' : 'mensagens ficaram'} sem confirmação de envio (a
          conexão caiu no meio). Confira no Chatwoot antes de reenviar, para o cliente não receber
          em dobro.
        </p>
      )}

      <section className="grade-detalhe">
        <div className="cartao">
          <div className="progresso-topo">
            <div>
              <b className="numero-grande">{stats.total - stats.pendentes}</b>
              <span className="muted"> de {stats.total} clientes processados</span>
            </div>
            {isScheduled ? (
              <span className="selo selo-agendado">Agendado</span>
            ) : campaign.pausada && stats.pendentes > 0 ? (
              <span className="selo selo-incerto">Pausado</span>
            ) : aguardandoFuturo && campaign.proximoEnvioEm ? (
              <span className="selo selo-agendado">
                Agendado · próximo {formatDateTime(campaign.proximoEnvioEm)}
              </span>
            ) : stats.pendentes > 0 && foraDaJanela && janela ? (
              <span className="selo selo-agendado">Retoma às {janela.inicio}</span>
            ) : stats.pendentes > 0 ? (
              <span className="selo selo-enviado pulsar">Enviando…</span>
            ) : (
              <span className="selo selo-lido">Concluído</span>
            )}
          </div>

          <ProgressBar campaign={campaign} />

          <div className="legenda">
            {legend.map((st) => (
              <span key={st}>
                <i className={`seg-${st}`} /> {MESSAGE_STATUS_LABELS[st]} <b>{stats[st]}</b>
              </span>
            ))}
          </div>

          <div className="funil">
            {funnel.map((item) => (
              <div key={item.k}>
                <span>{item.k}</span>
                <b>{percent(item.v, item.de)}%</b>
                <div className="funil-barra">
                  <span style={{ width: `${percent(item.v, item.de)}%` }} />
                </div>
                <small>{item.v} pessoas</small>
              </div>
            ))}
          </div>
        </div>

        <div className="cartao">
          <h3>O que não foi entregue</h3>
          {failureReasons.length === 0 ? (
            <p className="muted" style={{ marginTop: 8 }}>
              {isScheduled
                ? 'Os envios ainda não foram iniciados.'
                : 'Todas as mensagens foram entregues normalmente até agora.'}
            </p>
          ) : (
            <ul className="motivos" style={{ marginTop: 12 }}>
              {failureReasons.map((err) => (
                <li key={err.codigo}>
                  <b>{err.qtd}</b>
                  <span>{err.motivo}</span>
                </li>
              ))}
            </ul>
          )}

          <div className="custo pequeno">
            <span>Atendimento das respostas</span>
            <b style={{ fontSize: 16 }}>Integrado à sua equipe</b>
            <small>Quando o cliente responde, a conversa aparece pronta para atendimento.</small>
          </div>
        </div>
      </section>

      <section className="cartao sem-pad">
        <div className="barra-filtros">
          <div className="abas">
            {tabs.map((tab) => (
              <button
                key={tab}
                type="button"
                className={filterStatus === tab ? 'ativo' : ''}
                onClick={() => setFilterStatus(tab)}
              >
                {tab === 'todos' ? 'Todos' : MESSAGE_STATUS_LABELS[tab]} (
                {tab === 'todos' ? stats.total : stats[tab]})
              </button>
            ))}
          </div>

          <input
            className="busca"
            placeholder="Buscar cliente ou telefone"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
          />
        </div>

        <div className="tabela-rolagem alta">
          <table className="tabela">
            <thead>
              <tr>
                <th>Cliente</th>
                <th>WhatsApp</th>
                {hasPerPassengerSchedule && <th>Envio programado</th>}
                <th>Situação</th>
                <th>Última interação</th>
              </tr>
            </thead>
            <tbody>
              {messages.map((m) => (
                <tr key={m.id} className="clicavel" onClick={() => setSelectedMsgId(m.id)}>
                  <td>
                    <div className="pax-cel">
                      <span className="avatar-pax">{getInitials(m.nome)}</span>
                      <div>
                        <strong>{m.nome}</strong>
                        {(m.checkin || m.checkout || m.tipo) && (
                          <small className="muted bloco">
                            {m.tipo === 'boas_vindas'
                              ? 'Boas-vindas'
                              : m.tipo === 'volte_sempre'
                              ? 'Volte sempre'
                              : ''}
                            {(m.tipo === 'boas_vindas' || m.tipo === 'volte_sempre') &&
                            (m.checkin || m.checkout)
                              ? ' · '
                              : ''}
                            {m.checkin ? `In ${m.checkin.slice(0, 5)}` : ''}
                            {m.checkin && m.checkout ? ' · ' : ''}
                            {m.checkout ? `Out ${m.checkout.slice(0, 5)}` : ''}
                          </small>
                        )}
                      </div>
                    </div>
                  </td>
                  <td className="mono">{formatPhone(m.telefone)}</td>
                  {hasPerPassengerSchedule && (
                    <td>
                      {m.agendadaPara ? (
                        <span className="selo selo-agendado">{formatDateTime(m.agendadaPara)}</span>
                      ) : (
                        '—'
                      )}
                    </td>
                  )}
                  <td>
                    <StatusBadge status={m.status} />
                  </td>
                  <td className="detalhe-cel">
                    {m.status === 'falhou' || m.status === 'incerto' ? (
                      <span className="txt-erro">{m.erro?.motivo}</span>
                    ) : m.resposta ? (
                      <span>“{m.resposta}”</span>
                    ) : (
                      <span className="muted">Clique para ver a mensagem</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {messages.length === 0 && (
            <p className="muted centro" style={{ padding: 24 }}>
              Nenhum cliente encontrado.
            </p>
          )}
        </div>

        {totalPages > 1 && (
          <div className="paginacao">
            <button
              type="button"
              className="btn-sec"
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
            >
              ← Anteriores
            </button>
            <span className="muted pequeno">
              Página {page} de {totalPages} · {data.totalFiltrado.toLocaleString('pt-BR')} clientes
            </span>
            <button
              type="button"
              className="btn-sec"
              disabled={page >= totalPages}
              onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
            >
              Próximos →
            </button>
          </div>
        )}
      </section>

      {selectedMsg && bodyTemplate && (
        <div className="modal-fundo" onClick={() => setSelectedMsgId(null)}>
          <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
            <header>
              <div>
                <strong>{selectedMsg.nome}</strong>
                <small className="muted bloco">{formatPhone(selectedMsg.telefone)}</small>
              </div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <StatusBadge status={selectedMsg.status} />
                <button
                  type="button"
                  className="btn-fechar-modal"
                  aria-label="Dispensar janela"
                  onClick={() => setSelectedMsgId(null)}
                >
                  ✕
                </button>
              </div>
            </header>

            <PhonePreview titulo={selectedMsg.nome}>
              <WhatsAppBubble
                texto={interpolateMessage(
                  selectedMsg.template
                    ? selectedMsg.corpoCustomizado ||
                        templates.find((t) => t.nome === selectedMsg.template)?.corpo ||
                        bodyTemplate
                    : bodyTemplate,
                  selectedMsg.variaveis
                )}
                lida={selectedMsg.status === 'lido' || selectedMsg.status === 'respondido'}
              />
              {selectedMsg.resposta && <div className="bolha resp">{selectedMsg.resposta}</div>}
            </PhonePreview>

            {selectedMsg.agendadaPara && (
              <p className="muted pequeno centro">
                Envio programado para {formatDateTime(selectedMsg.agendadaPara)}
              </p>
            )}

            {selectedMsg.status === 'na_fila' && !campaign.pausada && (
              <ConfirmButton
                className="btn"
                label={selectedMsg.agendadaPara ? 'Adiantar este envio' : 'Enviar este primeiro'}
                confirmLabel={`Enviar para ${selectedMsg.nome} à frente da fila`}
                onConfirm={() => handleSendOneNow(selectedMsg.id)}
              />
            )}

            {(selectedMsg.status === 'falhou' || selectedMsg.status === 'incerto') &&
              selectedMsg.erro && <p className="tag-erro bloco">{selectedMsg.erro.motivo}</p>}

            <button type="button" className="btn-sec" onClick={() => setSelectedMsgId(null)}>
              Fechar
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
