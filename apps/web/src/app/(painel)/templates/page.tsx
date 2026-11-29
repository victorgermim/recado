'use client';

import React, { useMemo, useState } from 'react';
import { TemplateCategory } from '@recado/shared';
import { TemplateItem, useApp } from '@/context/AppContext';
import { ConfirmButton } from '@/components/ConfirmButton';
import { CustomSelect } from '@/components/CustomSelect';
import {
  CategoryBadge,
  EmptyState,
  PageHeader,
  PhonePreview,
  TemplateStatusBadge,
  useEscapeKey,
  WhatsAppBubble,
} from '@/components/UiHelpers';

export default function TemplatesPage() {
  const { templates, regras, createTemplate, updateTemplate, deleteTemplate, isAdmin } = useApp();
  const [filter, setFilter] = useState<'todas' | 'operacional' | 'ofertas'>('todas');
  const [search, setSearch] = useState('');
  const [modalOpen, setModalOpen] = useState(false);
  const [editingTpl, setEditingTpl] = useState<TemplateItem | null>(null);
  const [feedback, setFeedback] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const usedInAutomations = useMemo(
    () => new Set(regras.map((r) => r.templateNome)),
    [regras]
  );

  const visibleTemplates = useMemo(() => {
    const q = search.trim().toLowerCase();
    return templates.filter((t) => {
      if (t.canal !== 'chatwoot') return false;
      if (filter === 'operacional' && t.categoria !== 'OPERACIONAL') return false;
      if (filter === 'ofertas' && t.categoria !== 'COMERCIAL') return false;
      if (!q) return true;
      return t.titulo.toLowerCase().includes(q) || t.corpo.toLowerCase().includes(q);
    });
  }, [templates, filter, search]);

  const totalCount = templates.filter((t) => t.canal === 'chatwoot').length;
  const operacionalCount = templates.filter(
    (t) => t.canal === 'chatwoot' && t.categoria === 'OPERACIONAL'
  ).length;
  const ofertasCount = templates.filter(
    (t) => t.canal === 'chatwoot' && t.categoria === 'COMERCIAL'
  ).length;

  async function handleDelete(tpl: TemplateItem) {
    setErrorMsg('');
    setFeedback('');
    try {
      await deleteTemplate(tpl.nome);
      setFeedback(`Mensagem “${tpl.titulo}” removida.`);
    } catch (err: any) {
      setErrorMsg(err?.message || 'Não foi possível excluir a mensagem.');
    }
  }

  return (
    <div className="tela">
      <PageHeader
        titulo="Mensagens prontas"
        sub="Textos salvos para enviar rapidamente aos clientes. Você pode criar, editar ou remover mensagens e usar na hora."
        acoes={
          isAdmin ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                setEditingTpl(null);
                setModalOpen(true);
              }}
            >
              + Nova mensagem
            </button>
          ) : undefined
        }
      />

      {feedback && (
        <p className="tag-ok bloco" role="status" style={{ cursor: 'pointer' }} onClick={() => setFeedback('')}>
          {feedback}
        </p>
      )}
      {errorMsg && (
        <p className="tag-erro bloco" role="alert">
          {errorMsg}
        </p>
      )}

      <div
        style={{
          display: 'flex',
          justifyContent: 'space-between',
          alignItems: 'center',
          gap: 12,
          flexWrap: 'wrap',
          marginBottom: 20,
        }}
      >
        <div className="abas" style={{ margin: 0 }}>
          <button
            type="button"
            className={filter === 'todas' ? 'ativo' : ''}
            onClick={() => setFilter('todas')}
          >
            Todas ({totalCount})
          </button>
          <button
            type="button"
            className={filter === 'operacional' ? 'ativo' : ''}
            onClick={() => setFilter('operacional')}
          >
            Operacionais e avisos ({operacionalCount})
          </button>
          <button
            type="button"
            className={filter === 'ofertas' ? 'ativo' : ''}
            onClick={() => setFilter('ofertas')}
          >
            Relacionamento e pesquisa ({ofertasCount})
          </button>
        </div>

        <input
          className="busca"
          type="search"
          placeholder="Buscar mensagem pronta…"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
      </div>

      {visibleTemplates.length === 0 ? (
        <section className="cartao">
          <EmptyState
            titulo="Nenhuma mensagem encontrada"
            descricao="Tente outro termo na busca ou crie uma nova mensagem pronta para a equipe."
            acao={
              search || filter !== 'todas' ? (
                <button
                  type="button"
                  className="btn-sec"
                  onClick={() => {
                    setFilter('todas');
                    setSearch('');
                  }}
                >
                  Limpar filtros
                </button>
              ) : isAdmin ? (
                <button
                  type="button"
                  className="btn"
                  onClick={() => {
                    setEditingTpl(null);
                    setModalOpen(true);
                  }}
                >
                  + Nova mensagem
                </button>
              ) : undefined
            }
          />
        </section>
      ) : (
        <section className="grade-tpl">
          {visibleTemplates.map((tpl) => {
            const boundToRule = usedInAutomations.has(tpl.nome);
            return (
              <article key={tpl.nome} className="cartao tpl-cartao">
                <header>
                  <div>
                    <strong>{tpl.titulo}</strong>
                    <small className="muted">
                      {tpl.variaveis.length}{' '}
                      {tpl.variaveis.length === 1 ? 'campo automático' : 'campos automáticos'}
                    </small>
                  </div>
                  <TemplateStatusBadge status={tpl.status} />
                </header>

                <div className="tpl-bolha">
                  <WhatsAppBubble texto={tpl.corpo} />
                </div>

                <footer style={{ flexWrap: 'wrap', gap: 8 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                    <CategoryBadge categoria={tpl.categoria} />
                    {boundToRule && (
                      <span className="selo selo-agendado" title="Vinculada a uma regra de automação">
                        Em automação
                      </span>
                    )}
                  </div>

                  {isAdmin && (
                    <div className="linha-acoes" style={{ marginTop: 0, gap: 6 }}>
                      <button
                        type="button"
                        className="btn-mini"
                        onClick={() => {
                          setEditingTpl(tpl);
                          setModalOpen(true);
                        }}
                      >
                        Editar
                      </button>
                      {!boundToRule && (
                        <ConfirmButton
                          className="btn-mini"
                          label="Excluir"
                          confirmLabel="Confirmar"
                          danger
                          onConfirm={() => handleDelete(tpl)}
                        />
                      )}
                    </div>
                  )}
                </footer>
              </article>
            );
          })}
        </section>
      )}

      {modalOpen && (
        <TemplateModal
          initial={editingTpl}
          onClose={() => {
            setModalOpen(false);
            setEditingTpl(null);
          }}
          onSave={async (payload) => {
            if (editingTpl) {
              await updateTemplate(editingTpl.nome, {
                titulo: payload.titulo,
                categoria: payload.categoria,
                corpo: payload.corpo,
                variaveis: payload.variaveis,
              });
              setFeedback(`Mensagem “${payload.titulo}” atualizada.`);
            } else {
              await createTemplate(payload);
              setFeedback(`Mensagem “${payload.titulo}” criada.`);
            }
            setModalOpen(false);
            setEditingTpl(null);
          }}
        />
      )}
    </div>
  );
}

function TemplateModal({
  initial,
  onClose,
  onSave,
}: {
  initial: TemplateItem | null;
  onClose: () => void;
  onSave: (payload: {
    titulo: string;
    categoria: TemplateCategory;
    canal: 'chatwoot';
    corpo: string;
    variaveis: string[];
  }) => Promise<void>;
}) {
  const isEditing = Boolean(initial);
  const [titulo, setTitulo] = useState(initial?.titulo ?? 'Aviso de horário na unidade');
  const [categoria, setCategoria] = useState<'OPERACIONAL' | 'COMERCIAL'>(
    initial?.categoria === 'COMERCIAL' ? 'COMERCIAL' : 'OPERACIONAL'
  );
  const [corpo, setCorpo] = useState(
    initial?.corpo ??
      `Oi, {{1}}! Tudo bem? Aqui é da recepção da *{{2}}* 🛎️\n\nSeu quarto fica pronto às *{{3}}*. Qualquer dúvida é só responder aqui!`
  );
  const [vars, setVars] = useState<string[]>(
    initial?.variaveis ?? ['nome', 'unidade', 'horario']
  );
  const [saving, setSaving] = useState(false);

  useEscapeKey(onClose, true);

  const placeholders = [...new Set([...corpo.matchAll(/\{\{(\d+)\}\}/g)].map((m) => Number(m[1])))].sort(
    (a, b) => a - b
  );
  const maxVar = placeholders.length ? Math.max(...placeholders) : 0;

  function insertVariable(key: string) {
    const nextIdx = maxVar + 1;
    setCorpo((prev) => `${prev}${prev.endsWith(' ') || !prev ? '' : ' '}{{${nextIdx}}}`);
    setVars((prev) => Object.assign([...prev], { [nextIdx - 1]: key }));
  }

  async function handleSave() {
    setSaving(true);
    try {
      await onSave({
        titulo: titulo.trim(),
        categoria,
        canal: 'chatwoot',
        corpo,
        variaveis: Array.from({ length: maxVar }, (_, idx) => vars[idx] || `campo ${idx + 1}`),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-fundo" onClick={onClose}>
      <div
        className="modal largo"
        role="dialog"
        aria-modal="true"
        aria-label={isEditing ? 'Editar mensagem pronta' : 'Nova mensagem pronta'}
        onClick={(e) => e.stopPropagation()}
      >
        <header>
          <h2>{isEditing ? 'Editar mensagem pronta' : 'Nova mensagem pronta'}</h2>
          <button
            type="button"
            className="btn-fechar-modal"
            aria-label="Dispensar janela"
            onClick={onClose}
          >
            ✕
          </button>
        </header>

        <div className="grade-novo">
          <div>
            <label className="campo">
              <span>Nome da mensagem</span>
              <input
                value={titulo}
                onChange={(e) => setTitulo(e.target.value)}
                placeholder="Ex.: Lembrete de fim do período"
              />
            </label>

            <label className="campo">
              <span>Tipo</span>
              <CustomSelect
                value={categoria}
                onChange={(val) => setCategoria(val as 'OPERACIONAL' | 'COMERCIAL')}
                options={[
                  { value: 'OPERACIONAL', label: 'Operacional e avisos (agendamento, confirmação, serviços)' },
                  { value: 'COMERCIAL', label: 'Relacionamento e pesquisa (volte sempre, avaliação)' },
                ]}
              />
            </label>

            <div className="campo">
              <span>Inserir campo automático da planilha</span>
              <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
                {[
                  ['nome', '+ Nome'],
                  ['unidade', '+ Unidade'],
                  ['inicio', '+ Início'],
                  ['fim', '+ Fim'],
                  ['data', '+ Data'],
                  ['horario', '+ Horário'],
                  ['servico', '+ Serviço'],
                  ['observacao', '+ Observação'],
                ].map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className="btn-mini"
                    onClick={() => insertVariable(key)}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <label className="campo">
              <span>Texto da mensagem (use *texto* para negrito)</span>
              <textarea
                rows={6}
                value={corpo}
                onChange={(e) => setCorpo(e.target.value)}
              />
            </label>

            {Array.from({ length: maxVar }, (_, idx) => (
              <label key={idx} className="campo inline">
                <code>{`{{${idx + 1}}}`}</code>
                <CustomSelect
                  value={vars[idx] ?? ''}
                  onChange={(val) =>
                    setVars((prev) => Object.assign([...prev], { [idx]: val }))
                  }
                  options={[
                    { value: '', label: '— preencher com —' },
                    ...['nome', 'unidade', 'inicio', 'fim', 'data', 'horario', 'servico', 'observacao'].map(
                      (opt) => ({ value: opt, label: opt })
                    ),
                  ]}
                />
              </label>
            ))}
          </div>

          <PhonePreview>
            <WhatsAppBubble texto={corpo} />
          </PhonePreview>
        </div>

        <div className="linha-acoes fim">
          <button type="button" className="btn-sec" onClick={onClose}>
            Cancelar
          </button>
          <button
            type="button"
            className="btn"
            disabled={!titulo.trim() || !corpo.trim() || saving}
            onClick={() => void handleSave()}
          >
            {saving
              ? 'Salvando…'
              : isEditing
              ? 'Salvar alterações'
              : 'Salvar mensagem pronta'}
          </button>
        </div>
      </div>
    </div>
  );
}
