'use client';

import React, { useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import {
  automationTimestampInZone,
  autoMapColumns,
  CADENCE_CONFIG,
  CadenceType,
  formatPhone,
  interpolateMessage,
  parseSpreadsheetDate,
  SPREADSHEET_COLUMNS,
} from '@recado/shared';
import { useApp } from '@/context/AppContext';
import {
  CategoryBadge,
  formatDateTime,
  PageHeader,
  PhonePreview,
  WhatsAppBubble,
} from '@/components/UiHelpers';
import { fetchSenders, SenderItem, senderOptionLabel } from '@/lib/senders';
import { CustomSelect } from '@/components/CustomSelect';
import { sampleFileName, shiftSampleDates } from '@/lib/sample';
import {
  criarImportacao,
  Importacao,
  LinhaImportacao,
  PreviaImportacao,
  previewImportacao,
  SITUACAO_LABELS,
  SituacaoEnvio,
} from '@/lib/clients';
import {
  downloadValidatedRowsAsCsv,
  ParsedSheet,
  parseSpreadsheetFile,
  ValidatedRow,
  validateSpreadsheetRows,
} from '@/lib/spreadsheet';

const STEPS = ['Lista', 'Conferir', 'Mensagem', 'Enviar'];
const CONF_PAGE_SIZE = 100;

function formatDurationEstimate(seconds: number): string {
  if (seconds < 60) return `~${Math.max(5, Math.round(seconds))} segundos`;
  const mins = Math.round(seconds / 60);
  if (mins < 60) return `~${mins} min`;
  const hours = Math.floor(mins / 60);
  const rem = mins % 60;
  return rem ? `~${hours}h ${rem}min` : `~${hours}h`;
}

function buildAutoVariables(row: ValidatedRow, variables: string[]): string[] {
  return variables.map((v) => {
    if (v === 'nome') return (row.valores.nome ?? '').trim().split(/\s+/)[0] || '';
    if (v === 'servico') return row.valores.passeio ?? '';
    return row.valores[v] ?? '';
  });
}

export default function NovoDisparoPage() {
  const router = useRouter();
  const { templates, regras, canal, atualizarRegra, appConfig, isAdmin } = useApp();

  const [step, setStep] = useState(0);
  const [sheet, setSheet] = useState<ParsedSheet | null>(null);
  const [parseError, setParseError] = useState('');
  const [columnMap, setColumnMap] = useState<Record<string, string | undefined>>({});
  const [edits, setEdits] = useState<Record<number, Record<string, string>>>({});
  const [removedRows, setRemovedRows] = useState<Set<number>>(new Set());
  const [filterTab, setFilterTab] = useState<'todos' | 'problema' | 'ok'>('todos');
  const [confPage, setConfPage] = useState(1);
  const [disabledStages, setDisabledStages] = useState<Set<'boas_vindas' | 'volte_sempre'>>(new Set());

  const [sendMode, setSendMode] = useState<'jornada' | 'unico'>('jornada');
  const [previewTab, setPreviewTab] = useState<'boas_vindas' | 'volte_sempre'>('boas_vindas');
  const [selectedTemplateName, setSelectedTemplateName] = useState('');
  const [customBody, setCustomBody] = useState('');
  const [editingBody, setEditingBody] = useState(false);
  const [cadence, setCadence] = useState<CadenceType>(canal?.cadenciaPadrao ?? 'segura');
  const [varMapping, setVarMapping] = useState<Record<number, string>>({});
  const [previewIndex, setPreviewIndex] = useState(0);

  const [campaignName, setCampaignName] = useState('');
  const [whenMode, setWhenMode] = useState<'agora' | 'agendar'>('agora');
  const [scheduledDateTime, setScheduledDateTime] = useState('');
  const [dragging, setDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [previa, setPrevia] = useState<PreviaImportacao | null>(null);
  const [previaErro, setPreviaErro] = useState('');
  const [previaCarregando, setPreviaCarregando] = useState(false);
  const [incluirDuplicatas, setIncluirDuplicatas] = useState(false);
  const [senderId, setSenderId] = useState('');
  const [numeros, setNumeros] = useState<SenderItem[]>([]);

  useEffect(() => {
    fetchSenders()
      .then((res) => setNumeros(res.numeros))
      .catch(() => setNumeros([]));
  }, []);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const validatedRows = useMemo(
    () => (sheet ? validateSpreadsheetRows(sheet, columnMap, edits, removedRows) : []),
    [sheet, columnMap, edits, removedRows]
  );

  const activeRows = validatedRows.filter((r) => !r.removido);
  const readyRows = activeRows.filter((r) => r.erros.length === 0);
  const errorRows = activeRows.filter((r) => r.erros.length > 0);
  const warningRows = readyRows.filter((r) => r.avisos.length > 0);
  const hasCheckinOrCheckout = readyRows.some(
    (r) => parseSpreadsheetDate(r.valores.checkin) || parseSpreadsheetDate(r.valores.checkout)
  );

  const welcomeRule = regras.find((r) => r.id === 'boas_vindas');
  const farewellRule = regras.find((r) => r.id === 'volte_sempre');
  const welcomeActive = Boolean(welcomeRule?.ativa && !disabledStages.has('boas_vindas'));
  const farewellActive = Boolean(farewellRule?.ativa && !disabledStages.has('volte_sempre'));
  const readyTemplates = templates.filter((t) => t.canal === 'chatwoot' && t.status === 'PRONTO');

  const selectedTpl = templates.find(
    (t) => t.nome === selectedTemplateName && t.canal === 'chatwoot'
  );
  const effectiveBody = customBody || selectedTpl?.corpo || '';

  const resolveMappedValue = (row: ValidatedRow, key?: string) => {
    if (!key) return '';
    if (key === 'primeiro_nome') return (row.valores.nome ?? '').trim().split(/\s+/)[0] || '';
    return row.valores[key] ?? '';
  };

  const resolveRowVariables = (row: ValidatedRow) =>
    selectedTpl ? selectedTpl.variaveis.map((_, idx) => resolveMappedValue(row, varMapping[idx])) : [];

  const eligibleSingleRows = readyRows.filter((r) =>
    resolveRowVariables(r).every((val) => val.trim() !== '')
  );
  const missingVarCount = readyRows.length - eligibleSingleRows.length;
  const estimatedSeconds = eligibleSingleRows.length * CADENCE_CONFIG[cadence].segMedio;

  const welcomeScheduled = useMemo(() => {
    if (!welcomeActive || !welcomeRule) return [];
    const tpl = templates.find((t) => t.nome === welcomeRule.templateNome);
    if (!tpl) return [];
    return readyRows
      .map((reg) => ({
        reg,
        envioEm: automationTimestampInZone(
          reg.valores.checkin,
          welcomeRule.direcao,
          welcomeRule.dias,
          welcomeRule.horario,
          appConfig.fuso
        ),
        vars: buildAutoVariables(reg, tpl.variaveis),
      }))
      .filter((item) => item.envioEm !== null && item.vars.every((v) => v.trim() !== ''));
  }, [readyRows, welcomeActive, welcomeRule, templates, appConfig.fuso]);

  const farewellScheduled = useMemo(() => {
    if (!farewellActive || !farewellRule) return [];
    const tpl = templates.find((t) => t.nome === farewellRule.templateNome);
    if (!tpl) return [];
    return readyRows
      .map((reg) => ({
        reg,
        envioEm: automationTimestampInZone(
          reg.valores.checkout,
          farewellRule.direcao,
          farewellRule.dias,
          farewellRule.horario,
          appConfig.fuso
        ),
        vars: buildAutoVariables(reg, tpl.variaveis),
      }))
      .filter((item) => item.envioEm !== null && item.vars.every((v) => v.trim() !== ''));
  }, [readyRows, farewellActive, farewellRule, templates, appConfig.fuso]);

  const totalJourneyMessages = welcomeScheduled.length + farewellScheduled.length;

  /** Lista enviada ao servidor: ele agenda cada cliente no fuso da operação e aponta duplicatas. */
  const importPayload = useMemo<Omit<Importacao, 'nome'> | null>(() => {
    if (step !== 3 || !sheet) return null;
    const mappedCols = new Set(Object.values(columnMap).filter((c): c is string => Boolean(c)));
    // validatedRows é memoizado; readyRows é recriado a cada render (re-dispararia a prévia sem parar).
    const prontas = validatedRows.filter((r) => !r.removido && r.erros.length === 0);
    const linhas: LinhaImportacao[] = prontas.map((row) => {
      const raw = sheet.linhas[row.idx - 1] ?? {};
      const extras = Object.fromEntries(
        Object.entries(raw).filter(([col, val]) => !mappedCols.has(col) && String(val).trim() !== '')
      );
      return {
        nome: row.valores.nome ?? '',
        telefone: row.telefone,
        hotel: row.valores.hotel || undefined,
        checkin: row.valores.checkin || undefined,
        checkout: row.valores.checkout || undefined,
        horario: row.valores.horario || undefined,
        passeio: row.valores.passeio || undefined,
        voo: row.valores.voo || undefined,
        extras,
        ...(sendMode === 'unico' ? { variaveis: resolveRowVariables(row) } : {}),
      };
    });
    const etapasAtivas = (['boas_vindas', 'volte_sempre'] as const).filter(
      (id) => !disabledStages.has(id)
    );
    return {
      origem: sheet.arquivo,
      modo: sendMode,
      cadencia: cadence,
      template: sendMode === 'unico' ? selectedTpl?.nome : undefined,
      corpoCustomizado:
        sendMode === 'unico' && selectedTpl && customBody !== selectedTpl.corpo ? customBody : null,
      agendadaPara:
        sendMode === 'unico' && whenMode === 'agendar' && scheduledDateTime
          ? new Date(scheduledDateTime).getTime()
          : null,
      duplicatas: incluirDuplicatas ? 'incluir' : 'pular',
      ...(sendMode === 'jornada' && disabledStages.size > 0 && etapasAtivas.length > 0
        ? { etapas: etapasAtivas }
        : {}),
      senderId: senderId || null,
      linhas,
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [step, sheet, columnMap, validatedRows, sendMode, cadence, selectedTpl, customBody, whenMode, scheduledDateTime, incluirDuplicatas, varMapping, senderId, disabledStages]);

  useEffect(() => {
    if (!importPayload) {
      setPrevia(null);
      return;
    }
    let cancelado = false;
    setPreviaCarregando(true);
    setPreviaErro('');
    previewImportacao({ ...importPayload, nome: 'Prévia' })
      .then((res) => {
        if (!cancelado) setPrevia(res);
      })
      .catch((err: Error) => {
        if (!cancelado) {
          setPrevia(null);
          setPreviaErro(err.message || 'Não foi possível calcular os agendamentos.');
        }
      })
      .finally(() => {
        if (!cancelado) setPreviaCarregando(false);
      });
    return () => {
      cancelado = true;
    };
  }, [importPayload]);

  const enviosPrevistos = previa?.resumo.envios ?? 0;

  async function handleFileLoad(file?: File) {
    if (!file) return;
    setParseError('');
    try {
      const parsed = await parseSpreadsheetFile(file);
      const mapped = autoMapColumns(parsed.colunas);
      setSheet(parsed);
      setColumnMap(mapped);
      setEdits({});
      setRemovedRows(new Set());
      setFilterTab('todos');
      setConfPage(1);
      setDisabledStages(new Set());
      setCampaignName(
        parsed.arquivo.replace(/\.(csv|txt|xlsx?|ods)$/i, '').replace(/[-_]+/g, ' ')
      );
      setSendMode(mapped.checkin || mapped.checkout ? 'jornada' : 'unico');
      setStep(1);
    } catch (err: any) {
      setParseError(err?.message || 'Não foi possível ler este arquivo.');
    }
  }

  /** Lista de exemplo com as datas trazidas para os próximos dias (nunca "vence"). */
  async function loadShiftedSample() {
    const res = await fetch('/clientes-exemplo.csv');
    const { texto, inicio, fim } = shiftSampleDates(await res.text(), new Date());
    return { texto, nome: sampleFileName(inicio, fim) };
  }

  async function handleLoadSample() {
    const { texto, nome } = await loadShiftedSample();
    await handleFileLoad(new File([texto], nome, { type: 'text/csv' }));
  }

  async function handleDownloadSample() {
    const { texto, nome } = await loadShiftedSample();
    const url = URL.createObjectURL(new Blob(['\uFEFF' + texto.replace(/^\uFEFF/, '')], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = nome;
    a.click();
    URL.revokeObjectURL(url);
  }

  function handleSelectTemplate(nome: string) {
    setSelectedTemplateName(nome);
    const tpl = templates.find((t) => t.nome === nome);
    setCustomBody(tpl?.corpo ?? '');
    setEditingBody(false);

    const nextMap: Record<number, string> = {};
    tpl?.variaveis.forEach((v, idx) => {
      if (v === 'nome') {
        nextMap[idx] = 'primeiro_nome';
        return;
      }
      const matchCol = SPREADSHEET_COLUMNS.find(
        (c) => c.chave === v || (v === 'servico' && c.chave === 'passeio')
      );
      nextMap[idx] = matchCol ? matchCol.chave : '';
    });
    setVarMapping(nextMap);
    setPreviewIndex(0);
  }

  async function handleConfirmDispatch(apenasAtualizar = false) {
    if (!importPayload) return;
    setSubmitting(true);
    try {
      const nome =
        campaignName.trim() || (sendMode === 'jornada' ? 'Lista de clientes' : 'Novo envio');
      const { campanha } = await criarImportacao({ ...importPayload, nome, apenasAtualizar });
      if (campanha) {
        router.push(`/envios/${campanha.id}`);
      } else {
        router.push('/clientes');
      }
    } catch (err: any) {
      setPreviaErro(err?.message || 'Não foi possível criar o envio.');
    } finally {
      setSubmitting(false);
    }
  }

  const missingRequiredColumns = !columnMap.nome || !columnMap.telefone;
  const canContinue = [
    Boolean(sheet),
    !missingRequiredColumns && readyRows.length > 0,
    sendMode === 'jornada'
      ? totalJourneyMessages > 0
      : Boolean(selectedTpl) && eligibleSingleRows.length > 0 && effectiveBody.trim().length > 0,
    sendMode === 'jornada'
      ? totalJourneyMessages > 0
      : whenMode === 'agora' || Boolean(scheduledDateTime),
  ][step];

  const displayedRows = validatedRows.filter((row) => {
    if (filterTab === 'todos') return true;
    if (filterTab === 'problema') {
      return !row.removido && (row.erros.length > 0 || row.avisos.length > 0);
    }
    return !row.removido && row.erros.length === 0;
  });
  const totalConfPages = Math.max(1, Math.ceil(displayedRows.length / CONF_PAGE_SIZE));
  const safeConfPage = Math.min(confPage, totalConfPages);
  const pagedDisplayedRows = displayedRows.slice(
    (safeConfPage - 1) * CONF_PAGE_SIZE,
    safeConfPage * CONF_PAGE_SIZE
  );

  const activeJourneyList = previewTab === 'boas_vindas' ? welcomeScheduled : farewellScheduled;
  const activeJourneyRule = previewTab === 'boas_vindas' ? welcomeRule : farewellRule;
  const activeJourneyTpl = templates.find((t) => t.nome === activeJourneyRule?.templateNome);
  const currentJourneyPreview = activeJourneyList.length
    ? activeJourneyList[previewIndex % activeJourneyList.length]
    : null;

  return (
    <div className="tela">
      <PageHeader
        titulo="Novo envio"
        sub="Suba sua planilha com as datas de check-in e check-out para agendar Boas-vindas e Volte sempre automaticamente, ou faça um envio avulso."
      />

      <ol className="passos">
        {STEPS.map((label, idx) => (
          <li
            key={label}
            className={idx === step ? 'atual' : idx < step ? 'feito' : ''}
          >
            <button
              type="button"
              disabled={idx > step}
              onClick={() => setStep(idx)}
            >
              <span>{idx < step ? '✓' : idx + 1}</span>
              {label}
            </button>
          </li>
        ))}
      </ol>

      {step === 0 && (
        <section className="cartao">
          <div
            className={`soltar ${dragging ? 'ativo' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragging(false);
              void handleFileLoad(e.dataTransfer.files[0]);
            }}
            onClick={() => fileInputRef.current?.click()}
          >
            <div className="soltar-icone">
              <svg
                viewBox="0 0 24 24"
                width="28"
                height="28"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                aria-hidden="true"
              >
                <path
                  d="M12 16V4m0 0l-4 4m4-4l4 4M4 16v3a1 1 0 001 1h14a1 1 0 001-1v-3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </div>
            <strong>Arraste sua lista de reservas aqui ou clique para escolher</strong>
            <span>
              Aceita Excel (.xlsx), CSV ou TXT separado por tabulação. Reconhece nome, WhatsApp,
              hotel, check-in, check-out e serviço automaticamente.
            </span>
            <input
              ref={fileInputRef}
              type="file"
              accept=".csv,.txt,.xlsx,.xls"
              hidden
              onChange={(e) => void handleFileLoad(e.target.files?.[0])}
            />
          </div>

          {parseError && <p className="erro-msg">{parseError}</p>}

          <div className="linha-acoes">
            <button type="button" className="btn-sec" onClick={() => void handleLoadSample()}>
              Carregar lista de exemplo (com check-in e check-out)
            </button>
            <button type="button" className="link" onClick={() => void handleDownloadSample()}>
              Baixar planilha modelo
            </button>
          </div>
        </section>
      )}

      {step === 1 && sheet && (
        <section className="cartao">
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              gap: 12,
              flexWrap: 'wrap',
              marginBottom: 14,
            }}
          >
            <div>
              <h2>Conferir clientes</h2>
              <p className="muted">
                Arquivo <b>{sheet.arquivo}</b> · {sheet.linhas.length} linhas carregadas.
              </p>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
              {hasCheckinOrCheckout && (
                <span className="selo selo-respondido">✓ Check-in e Check-out identificados</span>
              )}
              <button
                type="button"
                className="btn-sec"
                style={{ padding: '7px 13px', fontSize: 12.5 }}
                disabled={activeRows.length === 0}
                onClick={() =>
                  downloadValidatedRowsAsCsv(
                    sheet.arquivo,
                    validatedRows,
                    columnMap
                  )
                }
              >
                ⬇ Baixar em CSV
              </button>
            </div>
          </div>

          <div className="resumo-conf">
            <div className="kpi ok">
              <b>{readyRows.length}</b>
              <span>prontos para enviar</span>
            </div>
            <div className="kpi erro">
              <b>{errorRows.length}</b>
              <span>precisam de ajuste</span>
            </div>
            <div className="kpi aviso">
              <b>{warningRows.length}</b>
              <span>com atenção</span>
            </div>
            <div className="kpi">
              <b>{removedRows.size}</b>
              <span>removidos</span>
            </div>
          </div>

          <details className="detalhes-colunas" open={missingRequiredColumns}>
            <summary>
              <span>
                Colunas identificadas automaticamente (
                {Object.values(columnMap).filter(Boolean).length} de {sheet.colunas.length})
              </span>
              <span className="link pequeno">Ajustar colunas ▾</span>
            </summary>
            <div className="mapa">
              {SPREADSHEET_COLUMNS.map((col) => {
                const selectedHeader = columnMap[col.chave];
                const sampleValue = selectedHeader
                  ? sheet.linhas.find((l) => l[selectedHeader])?.[selectedHeader]
                  : undefined;

                return (
                  <label key={col.chave} className="mapa-item">
                    <span>
                      {col.rotulo} {col.obrigatorio && <em>obrigatório</em>}
                    </span>
                    <CustomSelect
                      value={selectedHeader ?? ''}
                      onChange={(val) =>
                        setColumnMap((prev) => ({
                          ...prev,
                          [col.chave]: val || undefined,
                        }))
                      }
                      options={[
                        { value: '', label: '— não usar —' },
                        ...sheet.colunas.map((h) => ({ value: h, label: h })),
                      ]}
                    />
                    <small>{selectedHeader ? `ex.: ${sampleValue ?? '—'}` : ' '}</small>
                  </label>
                );
              })}
            </div>
          </details>

          <div className="abas">
            {(['todos', 'problema', 'ok'] as const).map((tab) => (
              <button
                key={tab}
                type="button"
                className={filterTab === tab ? 'ativo' : ''}
                onClick={() => {
                  setFilterTab(tab);
                  setConfPage(1);
                }}
              >
                {tab === 'todos'
                  ? `Todos (${validatedRows.length})`
                  : tab === 'problema'
                  ? `Precisam de atenção (${errorRows.length + warningRows.length})`
                  : `Prontos (${readyRows.length})`}
              </button>
            ))}
          </div>

          <div className="tabela-rolagem">
            <table className="tabela">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Cliente</th>
                  <th>WhatsApp</th>
                  {SPREADSHEET_COLUMNS.filter((c) => !c.obrigatorio && columnMap[c.chave]).map(
                    (c) => (
                      <th key={c.chave}>{c.rotulo}</th>
                    )
                  )}
                  <th>Situação</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pagedDisplayedRows.map((row) => (
                  <tr
                    key={row.idx}
                    className={
                      row.removido
                        ? 'removido'
                        : row.erros.length
                        ? 'com-erro'
                        : row.avisos.length
                        ? 'com-aviso'
                        : ''
                    }
                  >
                    <td className="muted">{row.idx}</td>
                    {(['nome', 'telefone'] as const).map((field) => (
                      <td key={field}>
                        {row.erros.length && !row.removido ? (
                          <input
                            className="cel-edit"
                            value={row.valores[field] ?? ''}
                            placeholder={field === 'nome' ? 'Nome' : '(11) 99999-9999'}
                            onChange={(e) =>
                              setEdits((prev) => ({
                                ...prev,
                                [row.idx]: {
                                  ...prev[row.idx],
                                  [field]: e.target.value,
                                },
                              }))
                            }
                          />
                        ) : field === 'telefone' && row.telefone ? (
                          formatPhone(row.telefone)
                        ) : (
                          row.valores[field]
                        )}
                      </td>
                    ))}
                    {SPREADSHEET_COLUMNS.filter((c) => !c.obrigatorio && columnMap[c.chave]).map(
                      (c) => (
                        <td key={c.chave} className={row.valores[c.chave] ? '' : 'vazio'}>
                          {row.valores[c.chave] || 'vazio'}
                        </td>
                      )
                    )}
                    <td>
                      {row.removido ? (
                        <span className="muted">Removido</span>
                      ) : row.erros.length ? (
                        <span className="tag-erro">{row.erros.join(' · ')}</span>
                      ) : row.avisos.length ? (
                        <span className="tag-aviso">{row.avisos.join(' · ')}</span>
                      ) : (
                        <span className="tag-ok">Pronto</span>
                      )}
                    </td>
                    <td>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => {
                          const next = new Set(removedRows);
                          if (next.has(row.idx)) next.delete(row.idx);
                          else next.add(row.idx);
                          setRemovedRows(next);
                        }}
                      >
                        {row.removido ? 'Voltar' : 'Remover'}
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {totalConfPages > 1 && (
            <div
              className="linha-acoes"
              style={{ justifyContent: 'space-between', alignItems: 'center', marginTop: 12 }}
            >
              <small className="muted">
                Exibindo {(safeConfPage - 1) * CONF_PAGE_SIZE + 1}–
                {Math.min(safeConfPage * CONF_PAGE_SIZE, displayedRows.length)} de{' '}
                {displayedRows.length} linhas
              </small>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <button
                  type="button"
                  className="btn-mini"
                  disabled={safeConfPage <= 1}
                  onClick={() => setConfPage((p) => Math.max(1, p - 1))}
                >
                  ← Anterior
                </button>
                <small className="muted">
                  Página {safeConfPage} de {totalConfPages}
                </small>
                <button
                  type="button"
                  className="btn-mini"
                  disabled={safeConfPage >= totalConfPages}
                  onClick={() => setConfPage((p) => Math.min(totalConfPages, p + 1))}
                >
                  Próxima →
                </button>
              </div>
            </div>
          )}
        </section>
      )}

      {step === 2 && (
        <section className="grade-msg">
          <div className="cartao">
            <h2>Como deseja enviar?</h2>
            <div className="seletor-modo" style={{ marginTop: 12 }}>
              <button
                type="button"
                className={`modo-card ${sendMode === 'jornada' ? 'ativo' : ''}`}
                disabled={!hasCheckinOrCheckout}
                onClick={() => {
                  setSendMode('jornada');
                  setPreviewIndex(0);
                }}
              >
                <div className="modo-card-topo">
                  <strong>Automático (Check-in e Check-out)</strong>
                  <span className="selo selo-respondido">Recomendado</span>
                </div>
                <small>
                  {hasCheckinOrCheckout
                    ? 'Agenda Boas-vindas antes do check-in e Volte sempre após o check-out para cada cliente.'
                    : 'Adicione colunas de Check-in e Check-out na planilha para usar.'}
                </small>
              </button>

              <button
                type="button"
                className={`modo-card ${sendMode === 'unico' ? 'ativo' : ''}`}
                onClick={() => {
                  setSendMode('unico');
                  setPreviewIndex(0);
                }}
              >
                <div className="modo-card-topo">
                  <strong>Envio único (avulso)</strong>
                  <span className="selo selo-na_fila">Manual</span>
                </div>
                <small>
                  Envia uma única mensagem para toda a lista agora ou em um horário escolhido.
                </small>
              </button>
            </div>

            {sendMode === 'jornada' ? (
              <>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
                  {regras.map((rule) => {
                    const isCheckin = rule.referencia === 'checkin';
                    const enabledForImport = rule.ativa && !disabledStages.has(rule.id);
                    const count = isCheckin ? welcomeScheduled.length : farewellScheduled.length;
                    return (
                      <div
                        key={rule.id}
                        className={`regra-card ${enabledForImport ? 'ativa' : 'pausada'}`}
                        style={{ padding: 18 }}
                      >
                        <div className="regra-topo">
                          <div>
                            <strong style={{ fontSize: 15.5 }}>{rule.titulo}</strong>
                            <small className="muted bloco" style={{ marginTop: 2 }}>
                              {!rule.ativa
                                ? 'Desativada globalmente na tela de Automação'
                                : enabledForImport
                                ? `${count} clientes agendados com esta regra`
                                : 'Desativada para este envio'}
                            </small>
                          </div>
                          <button
                            type="button"
                            className={`switch ${enabledForImport ? 'on' : ''}`}
                            disabled={!rule.ativa && !isAdmin}
                            aria-label={
                              enabledForImport
                                ? `Desativar ${rule.titulo} neste envio`
                                : `Ativar ${rule.titulo} neste envio`
                            }
                            onClick={() => {
                              if (!rule.ativa) {
                                if (isAdmin) void atualizarRegra(rule.id, { ativa: true });
                                return;
                              }
                              setDisabledStages((prev) => {
                                const next = new Set(prev);
                                if (next.has(rule.id)) next.delete(rule.id);
                                else next.add(rule.id);
                                return next;
                              });
                            }}
                          />
                        </div>

                        {enabledForImport && (
                          <>
                            <div className="regra-controles">
                              <span>Enviar</span>
                              <div className="stepper">
                                <button
                                  type="button"
                                  disabled={!isAdmin || rule.dias <= 0}
                                  onClick={() =>
                                    void atualizarRegra(rule.id, {
                                      dias: Math.max(0, rule.dias - 1),
                                    })
                                  }
                                >
                                  −
                                </button>
                                <b>
                                  {rule.dias} {rule.dias === 1 ? 'dia' : 'dias'}
                                </b>
                                <button
                                  type="button"
                                  disabled={!isAdmin || rule.dias >= 15}
                                  onClick={() =>
                                    void atualizarRegra(rule.id, {
                                      dias: Math.min(15, rule.dias + 1),
                                    })
                                  }
                                >
                                  +
                                </button>
                              </div>
                              <span>
                                {rule.direcao === 'antes' ? 'antes do' : 'depois do'}{' '}
                                <b>{isCheckin ? 'Check-in' : 'Check-out'}</b> às
                              </span>
                              <input
                                type="time"
                                disabled={!isAdmin}
                                value={rule.horario}
                                style={{ padding: '5px 8px', width: 98 }}
                                onChange={(e) =>
                                  void atualizarRegra(rule.id, { horario: e.target.value })
                                }
                              />
                            </div>

                            <label className="campo" style={{ marginBottom: 0 }}>
                              <span>Mensagem</span>
                              <CustomSelect
                                disabled={!isAdmin}
                                value={rule.templateNome}
                                onChange={(val) =>
                                  void atualizarRegra(rule.id, { templateNome: val })
                                }
                                options={readyTemplates.map((t) => ({
                                  value: t.nome,
                                  label: t.titulo,
                                }))}
                              />
                            </label>
                          </>
                        )}
                      </div>
                    );
                  })}
                </div>

                <h3>Agenda calculada para os primeiros clientes</h3>
                <div className="tabela-rolagem" style={{ maxHeight: 220 }}>
                  <table className="tabela">
                    <thead>
                      <tr>
                        <th>Cliente</th>
                        <th>Check-in</th>
                        <th>Boas-vindas</th>
                        <th>Check-out</th>
                        <th>Volte sempre</th>
                      </tr>
                    </thead>
                    <tbody>
                      {readyRows.slice(0, 6).map((row) => {
                        const inTs =
                          welcomeActive && welcomeRule
                            ? automationTimestampInZone(
                                row.valores.checkin,
                                welcomeRule.direcao,
                                welcomeRule.dias,
                                welcomeRule.horario,
                                appConfig.fuso
                              )
                            : null;
                        const outTs =
                          farewellActive && farewellRule
                            ? automationTimestampInZone(
                                row.valores.checkout,
                                farewellRule.direcao,
                                farewellRule.dias,
                                farewellRule.horario,
                                appConfig.fuso
                              )
                            : null;

                        return (
                          <tr key={row.idx}>
                            <td>
                              <b>{row.valores.nome?.split(' ')[0]}</b>
                            </td>
                            <td className="muted">{row.valores.checkin || '—'}</td>
                            <td>
                              {inTs ? (
                                <span className="selo selo-agendado">{formatDateTime(inTs)}</span>
                              ) : (
                                '—'
                              )}
                            </td>
                            <td className="muted">{row.valores.checkout || '—'}</td>
                            <td>
                              {outTs ? (
                                <span className="selo selo-lido">{formatDateTime(outTs)}</span>
                              ) : (
                                '—'
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </>
            ) : (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    flexWrap: 'wrap',
                    marginBottom: 6,
                  }}
                >
                  <h3>Escolha a mensagem</h3>
                  <span className="selo selo-canal-chatwoot">Canal de envio configurado</span>
                </div>

                <div className="lista-tpl">
                  {readyTemplates.map((tpl) => (
                    <button
                      key={tpl.nome}
                      type="button"
                      className={`tpl-opcao ${selectedTemplateName === tpl.nome ? 'ativo' : ''}`}
                      onClick={() => handleSelectTemplate(tpl.nome)}
                    >
                      <div>
                        <strong>{tpl.titulo}</strong>
                        <CategoryBadge categoria={tpl.categoria} />
                      </div>
                      <small>{tpl.corpo.replace(/\*/g, '').slice(0, 96)}…</small>
                    </button>
                  ))}
                </div>

                {selectedTpl && (
                  <>
                    <div style={{ marginTop: 14 }}>
                      {editingBody ? (
                        <label className="campo" style={{ marginTop: 6 }}>
                          <span>Texto deste envio</span>
                          <textarea
                            rows={5}
                            value={customBody}
                            onChange={(e) => setCustomBody(e.target.value)}
                          />
                        </label>
                      ) : (
                        <button
                          type="button"
                          className="link pequeno"
                          onClick={() => setEditingBody(true)}
                        >
                          ✎ Ajustar texto para este envio
                        </button>
                      )}
                    </div>

                    <h3>Dados preenchidos automaticamente</h3>
                    <div className="vars">
                      {selectedTpl.variaveis.map((varName, idx) => (
                        <label key={idx}>
                          <span className="vars-etiqueta">
                            <code>{`{{${idx + 1}}}`}</code> {varName}
                          </span>
                          <CustomSelect
                            value={varMapping[idx] ?? ''}
                            onChange={(val) =>
                              setVarMapping((prev) => ({
                                ...prev,
                                [idx]: val,
                              }))
                            }
                            options={[
                              { value: '', label: '— escolha a coluna —' },
                              { value: 'primeiro_nome', label: 'Primeiro nome' },
                              ...SPREADSHEET_COLUMNS.filter((c) => columnMap[c.chave]).map((c) => ({
                                value: c.chave,
                                label: c.rotulo,
                              })),
                            ]}
                          />
                        </label>
                      ))}
                    </div>

                    <h3>Velocidade de envio</h3>
                    <label className="campo" style={{ marginBottom: 4 }}>
                      <CustomSelect
                        value={cadence}
                        onChange={(val) => setCadence(val as CadenceType)}
                        options={Object.entries(CADENCE_CONFIG).map(([key, cfg]) => ({
                          value: key,
                          label: cfg.rotulo,
                        }))}
                      />
                      <small className="muted">{CADENCE_CONFIG[cadence].descricao}</small>
                    </label>

                    {missingVarCount > 0 && (
                      <p className="tag-aviso bloco" style={{ marginTop: 12 }}>
                        {missingVarCount}{' '}
                        {missingVarCount === 1 ? 'cliente está' : 'clientes estão'} sem algum
                        campo desta mensagem e não {missingVarCount === 1 ? 'vai' : 'vão'} entrar
                        neste envio.
                      </p>
                    )}
                  </>
                )}
              </>
            )}
          </div>

          <div className="lado-previa">
            {sendMode === 'jornada' ? (
              <>
                <div
                  className="modo-pill"
                  style={{ width: '100%', display: 'grid', gridTemplateColumns: '1fr 1fr', marginBottom: 0 }}
                >
                  <button
                    type="button"
                    className={previewTab === 'boas_vindas' ? 'ativo' : ''}
                    onClick={() => setPreviewTab('boas_vindas')}
                  >
                    Boas-vindas
                  </button>
                  <button
                    type="button"
                    className={previewTab === 'volte_sempre' ? 'ativo' : ''}
                    onClick={() => setPreviewTab('volte_sempre')}
                  >
                    Volte sempre
                  </button>
                </div>

                {currentJourneyPreview && activeJourneyTpl && activeJourneyRule ? (
                  <>
                    <PhonePreview subtitulo="online">
                      <WhatsAppBubble
                        texto={interpolateMessage(activeJourneyTpl.corpo, currentJourneyPreview.vars)}
                        hora={activeJourneyRule.horario}
                      />
                    </PhonePreview>

                    <div className="previa-nav">
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() =>
                          setPreviewIndex(
                            (i) => (i - 1 + activeJourneyList.length) % activeJourneyList.length
                          )
                        }
                      >
                        ←
                      </button>
                      <span>
                        <b>{currentJourneyPreview.reg.valores.nome?.split(' ')[0]}</b> ·{' '}
                        {formatDateTime(currentJourneyPreview.envioEm!)}
                      </span>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() =>
                          setPreviewIndex((i) => (i + 1) % activeJourneyList.length)
                        }
                      >
                        →
                      </button>
                    </div>

                    <div className="custo">
                      <span>Envios que serão agendados</span>
                      <b>{totalJourneyMessages} mensagens</b>
                      <small>
                        {welcomeScheduled.length} boas-vindas + {farewellScheduled.length} volte
                        sempre · sem custo extra
                      </small>
                    </div>
                  </>
                ) : (
                  <div className="previa-vazia">
                    Ative ao menos uma regra (Boas-vindas ou Volte sempre) para ver a prévia no
                    WhatsApp.
                  </div>
                )}
              </>
            ) : selectedTpl && eligibleSingleRows.length > 0 ? (
              <>
                <PhonePreview subtitulo="online">
                  <WhatsAppBubble
                    texto={interpolateMessage(
                      effectiveBody,
                      resolveRowVariables(
                        eligibleSingleRows[previewIndex % eligibleSingleRows.length]
                      )
                    )}
                  />
                </PhonePreview>

                <div className="previa-nav">
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() =>
                      setPreviewIndex(
                        (i) => (i - 1 + eligibleSingleRows.length) % eligibleSingleRows.length
                      )
                    }
                  >
                    ←
                  </button>
                  <span>
                    <b>
                      {
                        eligibleSingleRows[previewIndex % eligibleSingleRows.length].valores.nome?.split(
                          ' '
                        )[0]
                      }
                    </b>{' '}
                    · {(previewIndex % eligibleSingleRows.length) + 1}/{eligibleSingleRows.length}
                  </span>
                  <button
                    type="button"
                    className="btn-mini"
                    onClick={() =>
                      setPreviewIndex((i) => (i + 1) % eligibleSingleRows.length)
                    }
                  >
                    →
                  </button>
                </div>

                <div className="custo">
                  <span>Tempo estimado de envio</span>
                  <b>{formatDurationEstimate(estimatedSeconds)}</b>
                  <small>{eligibleSingleRows.length} clientes · sem custo por mensagem</small>
                </div>
              </>
            ) : (
              <div className="previa-vazia">
                Escolha uma mensagem ao lado para ver exatamente como ela chega no WhatsApp do
                cliente.
              </div>
            )}
          </div>
        </section>
      )}

      {step === 3 && (
        <section className="cartao confirmar">
          <div>
            <h2>
              {sendMode === 'jornada'
                ? 'Confirmar agendamentos automáticos'
                : 'Tudo pronto para enviar'}
            </h2>
            <p className="muted">
              {sendMode === 'jornada'
                ? 'Cada cliente receberá as mensagens na data exata do seu check-in e check-out.'
                : 'Confira o resumo abaixo e escolha se deseja enviar agora ou agendar.'}{' '}
              <Link className="link pequeno" href="/uso-responsavel">
                Ver ritmo, limites e uso responsável →
              </Link>
            </p>
          </div>

          {sendMode === 'jornada' ? (
            <dl className="resumo">
              <div>
                <dt>Planilha</dt>
                <dd>{sheet?.arquivo}</dd>
              </div>
              <div>
                <dt>Boas-vindas</dt>
                <dd>
                  {welcomeActive && welcomeRule
                    ? `${welcomeScheduled.length} envios (${welcomeRule.dias}d antes)`
                    : 'Desativada'}
                </dd>
              </div>
              <div>
                <dt>Volte sempre</dt>
                <dd>
                  {farewellActive && farewellRule
                    ? `${farewellScheduled.length} envios (${farewellRule.dias}d depois)`
                    : 'Desativada'}
                </dd>
              </div>
              <div>
                <dt>Total agendado</dt>
                <dd>{totalJourneyMessages} mensagens</dd>
              </div>
            </dl>
          ) : (
            selectedTpl && (
              <dl className="resumo">
                <div>
                  <dt>Lista</dt>
                  <dd>{sheet?.arquivo}</dd>
                </div>
                <div>
                  <dt>Mensagem</dt>
                  <dd>{selectedTpl.titulo}</dd>
                </div>
                <div>
                  <dt>Clientes</dt>
                  <dd>
                    {eligibleSingleRows.length}{' '}
                    <small className="muted">de {validatedRows.length}</small>
                  </dd>
                </div>
                <div>
                  <dt>Tempo estimado</dt>
                  <dd>{formatDurationEstimate(estimatedSeconds)}</dd>
                </div>
              </dl>
            )
          )}

          <div className="previa-importacao" aria-live="polite">
            {previaCarregando && <p className="muted">Calculando os agendamentos de cada cliente…</p>}
            {previaErro && <p className="tag-erro bloco">{previaErro}</p>}
            {previa && !previaCarregando && (
              <>
                <p className="previa-total">
                  <strong>{previa.resumo.clientes}</strong> clientes ({previa.resumo.clientesNovos} novos) ·{' '}
                  <strong>{previa.resumo.envios}</strong> envios
                  {previa.resumo.primeiroEnvio && previa.resumo.ultimoEnvio
                    ? ` entre ${formatDateTime(previa.resumo.primeiroEnvio)} e ${formatDateTime(previa.resumo.ultimoEnvio)}`
                    : ''}
                </p>
                <ul className="chips-situacao">
                  {(['duplicata', 'repetida', 'atrasada', 'expirada', 'sem_dados', 'opt_out'] as SituacaoEnvio[])
                    .filter((k) => previa.resumo[k] > 0)
                    .map((k) => (
                      <li key={k} className={`chip-situacao chip-${k}`}>
                        <strong>{previa.resumo[k]}</strong> {SITUACAO_LABELS[k]}
                      </li>
                    ))}
                </ul>
                {(previa.resumo.duplicata > 0 || previa.resumo.repetida > 0) && (
                  <label className="check-linha">
                    <input
                      type="checkbox"
                      checked={incluirDuplicatas}
                      onChange={(e) => setIncluirDuplicatas(e.target.checked)}
                    />{' '}
                    Enviar as duplicatas mesmo assim
                  </label>
                )}
                {enviosPrevistos === 0 && previa.resumo.clientes > 0 && (
                  <p className="muted" style={{ marginTop: 8 }}>
                    Nenhuma mensagem nova será enviada, mas você pode salvar/atualizar o cadastro e as reservas dos{' '}
                    <b>{previa.resumo.clientes}</b> clientes desta lista.
                  </p>
                )}
                {previa.atencao.length > 0 && (
                  <details className="atencao-lista">
                    <summary>Ver as {previa.atencao.length} mensagens que pedem atenção</summary>
                    <table className="tabela">
                      <thead>
                        <tr>
                          <th>Linha</th>
                          <th>Cliente</th>
                          <th>Mensagem</th>
                          <th>Situação</th>
                        </tr>
                      </thead>
                      <tbody>
                        {previa.atencao.slice(0, 200).map((a) => (
                          <tr key={`${a.linha}-${a.tipo}-${a.template}`}>
                            <td className="num">{a.linha}</td>
                            <td>
                              {a.nome}
                              <br />
                              <small className="muted">{formatPhone(a.telefone)}</small>
                            </td>
                            <td>
                              {a.tipo === 'boas_vindas'
                                ? 'Boas-vindas'
                                : a.tipo === 'volte_sempre'
                                ? 'Volte sempre'
                                : a.template}
                              {a.agendadaPara ? (
                                <small className="muted"> · {formatDateTime(a.agendadaPara)}</small>
                              ) : null}
                            </td>
                            <td>
                              {SITUACAO_LABELS[a.situacao]}
                              {a.duplicataDe && (
                                <>
                                  {' · '}
                                  <Link className="link" href={`/envios/${a.duplicataDe.campanhaId}`}>
                                    {a.duplicataDe.campanhaNome}
                                  </Link>
                                </>
                              )}
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </details>
                )}
              </>
            )}
          </div>

          {numeros.length > 1 && (
            <label className="campo">
              <span>Enviar por</span>
              <CustomSelect
                value={senderId}
                onChange={(val) => setSenderId(val)}
                ariaLabel="Enviar por"
                options={[
                  { value: '', label: 'Automático (divide entre os números conectados)' },
                  ...numeros.map((n) => ({
                    value: n.id,
                    label: senderOptionLabel(n),
                  })),
                ]}
              />
            </label>
          )}

          <label className="campo">
            <span>Nome de identificação (para o histórico)</span>
            <input
              value={campaignName}
              onChange={(e) => setCampaignName(e.target.value)}
            />
          </label>

          {sendMode === 'unico' && (
            <div className="campo">
              <span>Quando enviar</span>
              <div className="opcoes">
                <label className={whenMode === 'agora' ? 'ativo' : ''}>
                  <input
                    type="radio"
                    checked={whenMode === 'agora'}
                    onChange={() => setWhenMode('agora')}
                  />{' '}
                  Enviar agora
                </label>
                <label className={whenMode === 'agendar' ? 'ativo' : ''}>
                  <input
                    type="radio"
                    checked={whenMode === 'agendar'}
                    onChange={() => setWhenMode('agendar')}
                  />{' '}
                  Agendar horário
                </label>
                {whenMode === 'agendar' && (
                  <input
                    type="datetime-local"
                    value={scheduledDateTime}
                    onChange={(e) => setScheduledDateTime(e.target.value)}
                  />
                )}
              </div>
            </div>
          )}

          {!canal && (
            <p className="tag-aviso bloco">
              Nenhum canal de envio conectado: as mensagens esperam na fila até um canal ficar pronto.{' '}
              <Link className="link" href="/canais">
                Configurar canal →
              </Link>
            </p>
          )}
        </section>
      )}

      <footer className="rodape-passos">
        {step > 0 && (
          <button type="button" className="btn-sec" onClick={() => setStep(step - 1)}>
            ← Voltar
          </button>
        )}
        <span className="espaco" />
        {step === 1 && missingRequiredColumns && (
          <span className="muted">Indique qual coluna é o nome e qual é o telefone.</span>
        )}
        {step > 0 && step < 3 && (
          <button
            type="button"
            className="btn"
            disabled={!canContinue}
            onClick={() => setStep(step + 1)}
          >
            Continuar →
          </button>
        )}
        {step === 3 && (
          <>
            {enviosPrevistos === 0 && (previa?.resumo.clientes ?? 0) > 0 && (
              <button
                type="button"
                className="btn-sec"
                disabled={submitting || previaCarregando}
                onClick={() => void handleConfirmDispatch(true)}
              >
                {submitting
                  ? 'Salvando…'
                  : `Apenas salvar/atualizar ${previa!.resumo.clientes} clientes`}
              </button>
            )}
            <button
              type="button"
              className="btn btn-grande"
              disabled={!canContinue || submitting || previaCarregando || enviosPrevistos === 0}
              onClick={() => void handleConfirmDispatch(false)}
            >
              {submitting
                ? 'Processando…'
                : sendMode === 'jornada'
                ? `Confirmar e agendar ${enviosPrevistos} mensagens`
                : `${whenMode === 'agendar' ? 'Agendar envio' : 'Enviar agora'} para ${enviosPrevistos} clientes`}
            </button>
          </>
        )}
      </footer>
    </div>
  );
}
