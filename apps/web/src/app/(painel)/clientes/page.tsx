'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { formatPhone, validateAndNormalizePhone } from '@recado/shared';
import { useApp } from '@/context/AppContext';
import { EmptyState, formatDateTime, PageHeader, useEscapeKey } from '@/components/UiHelpers';
import { ConfirmButton } from '@/components/ConfirmButton';
import { CustomSelect } from '@/components/CustomSelect';
import { CopyButton } from '@/components/Toast';
import {
  CampoCliente,
  ClienteResumo,
  createCampoCliente,
  createCliente,
  deleteCampoCliente,
  fetchCamposCliente,
  fetchClientes,
  updateCampoCliente,
} from '@/lib/clients';

const PAGE_SIZE = 50;

function formatIsoDay(iso?: string) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function CamposDoCadastro() {
  const [campos, setCampos] = useState<CampoCliente[]>([]);
  const [rotulo, setRotulo] = useState('');
  const [tipo, setTipo] = useState<CampoCliente['tipo']>('texto');
  const [opcoes, setOpcoes] = useState('');
  const [erro, setErro] = useState('');

  const load = useCallback(async () => {
    setCampos((await fetchCamposCliente()).campos);
  }, []);

  useEffect(() => {
    load().catch((err: Error) => setErro(err.message));
  }, [load]);

  async function criar(e: React.FormEvent) {
    e.preventDefault();
    setErro('');
    try {
      await createCampoCliente({
        rotulo,
        tipo,
        opcoes: tipo === 'lista' ? opcoes.split(',').map((o) => o.trim()).filter(Boolean) : [],
      });
      setRotulo('');
      setOpcoes('');
      await load();
    } catch (err: any) {
      setErro(err.message);
    }
  }

  return (
    <details className="cartao bloco-config">
      <summary>Campos do cadastro ({campos.length})</summary>
      <p className="muted">
        Campos extras que a equipe preenche na ficha do cliente (ex.: número do quarto, preferência de assento).
      </p>
      {erro && <p className="tag-erro">{erro}</p>}
      {campos.length > 0 && (
        <table className="tabela">
          <thead>
            <tr>
              <th>Campo</th>
              <th>Tipo</th>
              <th>Situação</th>
              <th />
            </tr>
          </thead>
          <tbody>
            {campos.map((c) => (
              <tr key={c.id}>
                <td>
                  {c.rotulo}
                  {c.tipo === 'lista' && <small className="muted"> · {c.opcoes.join(', ')}</small>}
                </td>
                <td>{c.tipo}</td>
                <td>
                  <button
                    type="button"
                    className="btn-sec"
                    onClick={() => void updateCampoCliente(c.id, { ativo: !c.ativo }).then(load)}
                  >
                    {c.ativo ? 'Ativo · desativar' : 'Inativo · ativar'}
                  </button>
                </td>
                <td>
                  <ConfirmButton
                    label="Remover"
                    confirmLabel="Remover campo"
                    danger
                    onConfirm={() => deleteCampoCliente(c.id).then(load)}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      <form className="linha-form" onSubmit={criar}>
        <label className="campo">
          <span>Nome do campo</span>
          <input value={rotulo} onChange={(e) => setRotulo(e.target.value)} placeholder="Número do quarto" required />
        </label>
        <label className="campo">
          <span>Tipo</span>
          <CustomSelect
            value={tipo}
            onChange={(val) => setTipo(val as CampoCliente['tipo'])}
            options={[
              { value: 'texto', label: 'Texto' },
              { value: 'numero', label: 'Número' },
              { value: 'data', label: 'Data' },
              { value: 'lista', label: 'Lista de opções' },
            ]}
          />
        </label>
        {tipo === 'lista' && (
          <label className="campo">
            <span>Opções (separadas por vírgula)</span>
            <input value={opcoes} onChange={(e) => setOpcoes(e.target.value)} placeholder="Janela, Corredor" />
          </label>
        )}
        <button type="submit" className="btn">
          Adicionar campo
        </button>
      </form>
    </details>
  );
}

function NovoClienteModal({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [nome, setNome] = useState('');
  const [telefone, setTelefone] = useState('');
  const [email, setEmail] = useState('');
  const [documento, setDocumento] = useState('');
  const [origemCliente, setOrigemCliente] = useState('');
  const [etiquetas, setEtiquetas] = useState('');
  const [observacoes, setObservacoes] = useState('');
  const [erro, setErro] = useState('');
  const [telefoneExistente, setTelefoneExistente] = useState('');
  const [salvando, setSalvando] = useState(false);

  useEscapeKey(onClose, true);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    setErro('');
    setTelefoneExistente('');
    setSalvando(true);
    try {
      const { cliente } = await createCliente({
        nome,
        telefone,
        email: email.trim() || undefined,
        documento: documento.trim() || undefined,
        origemCliente: origemCliente.trim() || undefined,
        etiquetas: etiquetas
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        observacoes: observacoes.trim() || undefined,
      });
      router.push(`/clientes/${cliente.telefone}`);
    } catch (err: any) {
      setErro(err?.message || 'Não foi possível cadastrar o cliente.');
      if (err?.status === 409) {
        const norm = validateAndNormalizePhone(telefone);
        if (!norm.erro) setTelefoneExistente(norm.numero);
      }
    } finally {
      setSalvando(false);
    }
  }

  return (
    <div className="modal-fundo" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <strong>Novo cliente</strong>
            <small className="muted bloco">Cadastre para abrir a ficha ou enviar uma mensagem individual.</small>
          </div>
          <button type="button" className="btn-fechar-modal" aria-label="Fechar janela" onClick={onClose}>
            ✕
          </button>
        </header>

        <form onSubmit={salvar}>
          {erro && (
            <p className="tag-erro bloco">
              {erro}{' '}
              {telefoneExistente && (
                <Link className="link" href={`/clientes/${telefoneExistente}`}>
                  Abrir ficha existente →
                </Link>
              )}
            </p>
          )}
          <label className="campo">
            <span>Nome *</span>
            <input value={nome} onChange={(e) => setNome(e.target.value)} placeholder="Nome completo" required />
          </label>
          <label className="campo">
            <span>WhatsApp *</span>
            <input
              value={telefone}
              onChange={(e) => setTelefone(e.target.value)}
              placeholder="(11) 99999-9999"
              required
            />
          </label>
          <label className="campo">
            <span>E-mail</span>
            <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="cliente@email.com" />
          </label>
          <label className="campo">
            <span>Documento (CPF/passaporte)</span>
            <input value={documento} onChange={(e) => setDocumento(e.target.value)} />
          </label>
          <label className="campo">
            <span>Origem do cliente</span>
            <input value={origemCliente} onChange={(e) => setOrigemCliente(e.target.value)} placeholder="Indicação, site, Instagram…" />
          </label>
          <label className="campo">
            <span>Etiquetas (separadas por vírgula)</span>
            <input value={etiquetas} onChange={(e) => setEtiquetas(e.target.value)} placeholder="VIP, grupo" />
          </label>
          <label className="campo">
            <span>Observações</span>
            <textarea rows={3} value={observacoes} onChange={(e) => setObservacoes(e.target.value)} />
          </label>
          <div className="linha-acoes">
            <button type="button" className="btn-sec" onClick={onClose}>
              Cancelar
            </button>
            <button type="submit" className="btn" disabled={salvando}>
              {salvando ? 'Cadastrando…' : 'Cadastrar e abrir ficha'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export default function ClientesPage() {
  const { isAdmin } = useApp();
  const [novoAberto, setNovoAberto] = useState(false);
  const [q, setQ] = useState('');
  const [busca, setBusca] = useState('');
  const [etiqueta, setEtiqueta] = useState('');
  const [origemCliente, setOrigemCliente] = useState('');
  const [page, setPage] = useState(1);
  const [clientes, setClientes] = useState<ClienteResumo[]>([]);
  const [total, setTotal] = useState(0);
  const [erro, setErro] = useState('');
  const [carregando, setCarregando] = useState(true);

  useEffect(() => {
    const t = setTimeout(() => {
      setBusca(q);
      setPage(1);
    }, 300);
    return () => clearTimeout(t);
  }, [q]);

  useEffect(() => {
    let cancelado = false;
    setCarregando(true);
    fetchClientes({ q: busca, etiqueta, origemCliente, page, limit: PAGE_SIZE })
      .then((res) => {
        if (cancelado) return;
        setClientes(res.clientes);
        setTotal(res.total);
        setErro('');
      })
      .catch((err: Error) => !cancelado && setErro(err.message))
      .finally(() => !cancelado && setCarregando(false));
    return () => {
      cancelado = true;
    };
  }, [busca, etiqueta, origemCliente, page]);

  const paginas = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return (
    <div className="tela">
      <PageHeader
        titulo="Clientes"
        sub="Cada telefone das listas vira um cliente, com os atendimentos e todas as mensagens. Complete o cadastro quando precisar."
        acoes={
          <button type="button" className="btn" onClick={() => setNovoAberto(true)}>
            + Novo cliente
          </button>
        }
      />

      {novoAberto && <NovoClienteModal onClose={() => setNovoAberto(false)} />}

      {isAdmin && <CamposDoCadastro />}

      <section className="cartao">
        <div className="filtros-linha">
          <input
            className="busca"
            type="search"
            placeholder="Buscar por nome, telefone ou e-mail"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            aria-label="Buscar clientes"
          />
          <input
            placeholder="Filtrar por origem"
            value={origemCliente}
            onChange={(e) => {
              setOrigemCliente(e.target.value.trim());
              setPage(1);
            }}
            aria-label="Filtrar por origem"
          />
          <span className="muted">
            {total} {total === 1 ? 'cliente' : 'clientes'}
          </span>
        </div>

        {erro && <p className="tag-erro">{erro}</p>}

        {carregando ? (
          <div style={{ padding: '14px 0', display: 'flex', flexDirection: 'column', gap: 12 }}>
            {[0, 1, 2, 3].map((idx) => (
              <div key={idx} className="skeleton-linha" style={{ height: 48, borderRadius: 12 }} />
            ))}
          </div>
        ) : clientes.length === 0 ? (
          <EmptyState
            titulo="Nenhum cliente encontrado"
            descricao={
              busca || origemCliente
                ? 'Nenhum cliente corresponde aos filtros aplicados.'
                : 'Cadastre um cliente agora ou suba uma lista pelo Novo envio.'
            }
            acao={
              <div className="linha-acoes">
                {(busca || origemCliente) && (
                  <button
                    type="button"
                    className="btn-sec"
                    onClick={() => {
                      setQ('');
                      setBusca('');
                      setOrigemCliente('');
                      setEtiqueta('');
                      setPage(1);
                    }}
                  >
                    Limpar filtros
                  </button>
                )}
                <button type="button" className="btn" onClick={() => setNovoAberto(true)}>
                  + Novo cliente
                </button>
                <Link className="btn-sec" href="/novo">
                  Subir uma lista
                </Link>
              </div>
            }
          />
        ) : (
          <div className="tabela-rolagem">
            <table className="tabela">
              <thead>
                <tr>
                  <th>Cliente</th>
                  <th>Último atendimento</th>
                  <th>Próximo envio</th>
                  <th>Origem</th>
                </tr>
              </thead>
              <tbody>
                {clientes.map((c) => (
                  <tr key={c.telefone} className="clicavel">
                    <td>
                      <Link className="link" href={`/clientes/${c.telefone}`}>
                        {c.nome || formatPhone(c.telefone)}
                      </Link>
                      <div className="fone-copiar">
                        <small className="muted">
                          {formatPhone(c.telefone)}
                          {c.optOut ? ' · pediu para não receber' : ''}
                        </small>
                        <CopyButton
                          value={formatPhone(c.telefone)}
                          toastMessage="Telefone copiado!"
                          title="Copiar telefone"
                        />
                      </div>
                    </td>
                    <td>
                      {c.ultimaReserva ? (
                        <>
                          {c.ultimaReserva.unidade || '—'}
                          <br />
                          <small className="muted">
                            {formatIsoDay(c.ultimaReserva.inicio)}
                            {c.ultimaReserva.fim ? ` → ${formatIsoDay(c.ultimaReserva.fim)}` : ''}
                            {c.reservas > 1 ? ` · ${c.reservas} atendimentos` : ''}
                          </small>
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {c.envioPendente ? (
                        <>
                          {c.envioPendente.proximoEm ? formatDateTime(c.envioPendente.proximoEm) : 'Na fila'}
                          {c.envioPendente.quantidade > 1 && (
                            <small className="muted"> · +{c.envioPendente.quantidade - 1}</small>
                          )}
                        </>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      {c.origemCliente ? (
                        <span className="selo selo-neutro">{c.origemCliente}</span>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        {paginas > 1 && (
          <div className="paginacao">
            <button type="button" className="btn-sec" disabled={page <= 1} onClick={() => setPage(page - 1)}>
              ← Anterior
            </button>
            <span className="muted">
              Página {page} de {paginas}
            </span>
            <button type="button" className="btn-sec" disabled={page >= paginas} onClick={() => setPage(page + 1)}>
              Próxima →
            </button>
          </div>
        )}
      </section>
    </div>
  );
}
