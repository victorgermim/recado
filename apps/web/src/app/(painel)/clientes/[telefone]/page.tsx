'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useParams, useRouter } from 'next/navigation';
import { buildTemplateVariables, formatPhone, interpolateMessage } from '@recado/shared';
import { useApp } from '@/context/AppContext';
import { ConfirmButton } from '@/components/ConfirmButton';
import { CustomSelect } from '@/components/CustomSelect';
import { CopyButton, useToast } from '@/components/Toast';
import { formatDateTime, PageHeader, PhonePreview, StatusBadge, WhatsAppBubble } from '@/components/UiHelpers';
import { sendMessageNow } from '@/lib/campaigns';
import { fetchSenders, SenderItem, senderOptionLabel } from '@/lib/senders';
import {
  CampoCliente,
  Cliente,
  deleteClienteLgpd,
  enviarMensagemIndividual,
  fetchCamposCliente,
  fetchCliente,
  MensagemCliente,
  Reserva,
  updateCliente,
} from '@/lib/clients';

const TIPO_LABEL: Record<string, string> = {
  boas_vindas: 'Boas-vindas',
  volte_sempre: 'Volte sempre',
  unico: 'Envio único',
  individual: 'Individual',
};

function formatIsoDay(iso?: string) {
  if (!iso) return '—';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

function isoToBr(iso?: string) {
  if (!iso) return '';
  const [y, m, d] = iso.split('-');
  return `${d}/${m}/${y}`;
}

/** Mensagem nova só para este cliente: variáveis já vêm do cadastro e do último atendimento. */
function NovaMensagem({
  cliente,
  reserva,
  onEnviada,
}: {
  cliente: Cliente;
  reserva?: Reserva;
  onEnviada: (aviso: string) => void;
}) {
  const { templates, appConfig } = useApp();
  const prontos = templates.filter((t) => t.canal === 'chatwoot' && t.status === 'PRONTO');
  const [nome, setNome] = useState('');
  const [valores, setValores] = useState<string[]>([]);
  const [erro, setErro] = useState('');
  const [enviando, setEnviando] = useState(false);
  const [senderId, setSenderId] = useState('');
  const [numeros, setNumeros] = useState<SenderItem[]>([]);
  const tpl = prontos.find((t) => t.nome === nome);

  useEffect(() => {
    fetchSenders()
      .then((res) => setNumeros(res.numeros))
      .catch(() => setNumeros([]));
  }, []);

  function escolher(novo: string) {
    setNome(novo);
    setErro('');
    const t = prontos.find((x) => x.nome === novo);
    setValores(
      t
        ? buildTemplateVariables(
            {
              nome: cliente.nome ?? reserva?.nomeCliente,
              unidade: reserva?.unidade,
              inicio: isoToBr(reserva?.inicio),
              fim: isoToBr(reserva?.fim),
              horario: reserva?.horario,
              servico: reserva?.servico,
              observacao: reserva?.observacao,
            },
            t.variaveis
          )
        : []
    );
  }

  async function enviar() {
    if (!tpl) return;
    setEnviando(true);
    setErro('');
    try {
      await enviarMensagemIndividual(cliente.telefone, {
        template: tpl.nome,
        variaveis: valores,
        senderId: senderId || null,
      });
      setNome('');
      setValores([]);
      onEnviada(
        appConfig.janelaEnvio
          ? `Mensagem na fila, à frente das demais. Sai no ritmo do número, entre ${appConfig.janelaEnvio.inicio} e ${appConfig.janelaEnvio.fim}.`
          : 'Mensagem na fila, à frente das demais.'
      );
    } catch (err: any) {
      setErro(err.message);
    } finally {
      setEnviando(false);
    }
  }

  if (cliente.optOut) {
    return (
      <section className="cartao">
        <h2>Nova mensagem</h2>
        <p className="muted">Este cliente pediu para não receber mensagens.</p>
      </section>
    );
  }

  return (
    <section className="cartao">
      <h2>Nova mensagem</h2>
      <label className="campo">
        <span>Mensagem</span>
        <CustomSelect
          value={nome}
          onChange={(val) => escolher(val)}
          ariaLabel="Escolher mensagem"
          placeholder="Escolha um modelo…"
          options={[
            { value: '', label: 'Escolha um modelo…' },
            ...prontos.map((t) => ({ value: t.nome, label: t.titulo })),
          ]}
        />
      </label>
      {tpl && (
        <>
          {tpl.variaveis.map((v, idx) => (
            <label key={`${v}-${idx}`} className="campo">
              <span>{v}</span>
              <input
                value={valores[idx] ?? ''}
                onChange={(e) => {
                  const next = [...valores];
                  next[idx] = e.target.value;
                  setValores(next);
                }}
              />
            </label>
          ))}
          {numeros.length > 1 && (
            <label className="campo">
              <span>Enviar por</span>
              <CustomSelect
                value={senderId}
                onChange={(val) => setSenderId(val)}
                ariaLabel="Enviar por"
                options={[
                  { value: '', label: 'Automático (divide entre os números conectados)' },
                  ...numeros.map((n) => ({ value: n.id, label: senderOptionLabel(n) })),
                ]}
              />
            </label>
          )}
          <PhonePreview titulo={cliente.nome ?? formatPhone(cliente.telefone)}>
            <WhatsAppBubble texto={interpolateMessage(tpl.corpo, valores)} />
          </PhonePreview>
          {erro && <p className="tag-erro">{erro}</p>}
          <button
            type="button"
            className="btn"
            disabled={enviando || valores.some((v) => !v.trim())}
            onClick={() => void enviar()}
          >
            {enviando ? 'Enviando…' : 'Enviar para este cliente'}
          </button>
        </>
      )}
    </section>
  );
}

interface Formulario {
  nome: string;
  email: string;
  documento: string;
  origemCliente: string;
  observacoes: string;
  etiquetas: string;
  camposExtras: Record<string, string>;
}

function toForm(c: Cliente): Formulario {
  return {
    nome: c.nome ?? '',
    email: c.email ?? '',
    documento: c.documento ?? '',
    origemCliente: c.origemCliente ?? '',
    observacoes: c.observacoes ?? '',
    etiquetas: c.etiquetas.join(', '),
    camposExtras: Object.fromEntries(
      Object.entries(c.camposExtras ?? {}).map(([k, v]) => [k, v === null || v === undefined ? '' : String(v)])
    ),
  };
}

export default function ClientePage() {
  const router = useRouter();
  const params = useParams<{ telefone: string }>();
  const telefone = decodeURIComponent(params.telefone);
  const { isAdmin, templates } = useApp();
  const toast = useToast();
  const [cliente, setCliente] = useState<Cliente | null>(null);
  const [reservas, setReservas] = useState<Reserva[]>([]);
  const [mensagens, setMensagens] = useState<MensagemCliente[]>([]);
  const [campos, setCampos] = useState<CampoCliente[]>([]);
  const [form, setForm] = useState<Formulario | null>(null);
  const [erro, setErro] = useState('');
  const [salvo, setSalvo] = useState('');
  const [salvando, setSalvando] = useState(false);
  const [aviso, setAviso] = useState('');

  const load = useCallback(async () => {
    const [ficha, camposRes] = await Promise.all([fetchCliente(telefone), fetchCamposCliente()]);
    setCliente(ficha.cliente);
    setReservas(ficha.reservas);
    setMensagens(ficha.mensagens);
    setCampos(camposRes.campos.filter((c) => c.ativo));
    setForm(toForm(ficha.cliente));
  }, [telefone]);

  useEffect(() => {
    load().catch((err: Error) => setErro(err.message));
  }, [load]);

  if (!cliente || !form) {
    return (
      <div className="tela">
        <PageHeader titulo="Cliente" />
        {erro ? (
          <p className="tag-erro">{erro}</p>
        ) : (
          <div className="grade-cliente">
            <div className="cartao" style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              {[0, 1, 2, 3, 4].map((i) => (
                <div key={i} className="skeleton-linha" style={{ height: 42, borderRadius: 10 }} />
              ))}
            </div>
            <div className="coluna-cliente">
              <div className="cartao">
                <div className="skeleton-linha" style={{ height: 84, borderRadius: 12 }} />
              </div>
              <div className="cartao">
                <div className="skeleton-linha" style={{ height: 110, borderRadius: 12 }} />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  }

  // Documento mascarado (operador) não é reenviado: só o admin troca o que já existe.
  const documentoBloqueado = !isAdmin && Boolean(cliente.documento);

  async function salvar(e: React.FormEvent) {
    e.preventDefault();
    if (!form) return;
    setSalvando(true);
    setErro('');
    setSalvo('');
    try {
      const camposExtras: Record<string, string | number | null> = {};
      for (const campo of campos) {
        const valor = (form.camposExtras[campo.chave] ?? '').trim();
        camposExtras[campo.chave] = !valor ? null : campo.tipo === 'numero' ? Number(valor) : valor;
      }
      const { cliente: atualizado } = await updateCliente(telefone, {
        nome: form.nome,
        email: form.email,
        origemCliente: form.origemCliente,
        observacoes: form.observacoes,
        etiquetas: form.etiquetas
          .split(',')
          .map((t) => t.trim())
          .filter(Boolean),
        camposExtras,
        ...(documentoBloqueado ? {} : { documento: form.documento }),
      });
      setCliente(atualizado);
      setForm(toForm(atualizado));
      setSalvo('Cadastro salvo.');
      toast.success('Cadastro salvo com sucesso!');
    } catch (err: any) {
      setErro(err.message);
      toast.error(err.message || 'Erro ao salvar cadastro.');
    } finally {
      setSalvando(false);
    }
  }

  const campo = (key: keyof Omit<Formulario, 'camposExtras'>) => ({
    value: form[key],
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) =>
      setForm({ ...form, [key]: e.target.value }),
  });

  return (
    <div className="tela">
      <Link className="link voltar" href="/clientes">
        ← Voltar para clientes
      </Link>
      <PageHeader
        titulo={cliente.nome || formatPhone(cliente.telefone)}
        sub={`${formatPhone(cliente.telefone)}${cliente.optOut ? ' · pediu para não receber mensagens' : ''}`}
        acoes={
          <CopyButton
            value={formatPhone(cliente.telefone)}
            toastMessage="Telefone copiado!"
            title="Copiar telefone do cliente"
          />
        }
      />

      {aviso && (
        <p className="tag-ok bloco" style={{ cursor: 'pointer' }} onClick={() => setAviso('')}>
          {aviso}
        </p>
      )}

      <div className="grade-cliente">
        <form className="cartao" onSubmit={salvar}>
          <h2>Cadastro</h2>
          {erro && <p className="tag-erro">{erro}</p>}
          {salvo && <p className="tag-ok">{salvo}</p>}
          <label className="campo">
            <span>Nome</span>
            <input {...campo('nome')} />
          </label>
          <label className="campo">
            <span>E-mail</span>
            <input type="email" {...campo('email')} />
          </label>
          <label className="campo">
            <span>Documento (CPF/passaporte)</span>
            <input {...campo('documento')} disabled={documentoBloqueado} />
            {documentoBloqueado && <small className="muted">Só um administrador altera o documento.</small>}
          </label>
          <label className="campo">
            <span>Origem do cliente</span>
            <input {...campo('origemCliente')} />
          </label>
          {campos.map((c) => (
            <label key={c.id} className="campo">
              <span>{c.rotulo}</span>
              {c.tipo === 'lista' ? (
                <CustomSelect
                  value={form.camposExtras[c.chave] ?? ''}
                  onChange={(val) =>
                    setForm({ ...form, camposExtras: { ...form.camposExtras, [c.chave]: val } })
                  }
                  options={[
                    { value: '', label: '—' },
                    ...c.opcoes.map((o) => ({ value: o, label: o })),
                  ]}
                />
              ) : (
                <input
                  type={c.tipo === 'numero' ? 'number' : c.tipo === 'data' ? 'date' : 'text'}
                  value={form.camposExtras[c.chave] ?? ''}
                  onChange={(e) =>
                    setForm({ ...form, camposExtras: { ...form.camposExtras, [c.chave]: e.target.value } })
                  }
                />
              )}
            </label>
          ))}
          <label className="campo">
            <span>Observações</span>
            <textarea rows={4} {...campo('observacoes')} />
          </label>
          <div className="linha-acoes cadastro-acoes">
            <button type="submit" className="btn" disabled={salvando}>
              {salvando ? 'Salvando…' : 'Salvar cadastro'}
            </button>
            {isAdmin && (
              <ConfirmButton
                className="btn-sec btn-perigo-sutil"
                label="Excluir cliente"
                confirmLabel="Confirmar exclusão"
                danger
                onConfirm={async () => {
                  try {
                    await deleteClienteLgpd(telefone);
                    toast.success('Cliente excluído.');
                    router.push('/clientes');
                  } catch (err: any) {
                    setErro(err?.message || 'Não foi possível excluir o cliente.');
                  }
                }}
              />
            )}
          </div>
        </form>

        <div className="coluna-cliente">
          <NovaMensagem
            cliente={cliente}
            reserva={reservas[0]}
            onEnviada={(texto) => {
              setAviso(texto);
              toast.success('Mensagem adicionada à fila!');
              void load();
            }}
          />

          <section className="cartao">
            <h2>Atendimentos ({reservas.length})</h2>
            {reservas.length === 0 ? (
              <p className="muted">Nenhum atendimento registrado.</p>
            ) : (
              <table className="tabela">
                <thead>
                  <tr>
                    <th>Cliente</th>
                    <th>Unidade</th>
                    <th>Início</th>
                    <th>Fim</th>
                  </tr>
                </thead>
                <tbody>
                  {reservas.map((r) => (
                    <tr key={r.id}>
                      <td>
                        {r.nomeCliente}
                        {(r.servico || r.observacao) && (
                          <>
                            <br />
                            <small className="muted">{[r.servico, r.observacao].filter(Boolean).join(' · ')}</small>
                          </>
                        )}
                      </td>
                      <td>{r.unidade || '—'}</td>
                      <td>{formatIsoDay(r.inicio)}</td>
                      <td>{formatIsoDay(r.fim)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>

          <section className="cartao">
            <h2>Mensagens ({mensagens.length})</h2>
            {mensagens.length === 0 ? (
              <p className="muted">Nenhuma mensagem para este cliente.</p>
            ) : (
              <table className="tabela">
                <thead>
                  <tr>
                    <th>Mensagem</th>
                    <th>Quando</th>
                    <th>Situação</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {mensagens.map((m) => (
                    <tr key={m.id}>
                      <td>
                        {templates.find((t) => t.nome === m.template)?.titulo ??
                          TIPO_LABEL[m.tipo ?? ''] ??
                          m.template}
                        <br />
                        <Link className="link" href={`/envios/${m.campanhaId}`}>
                          <small>{m.campanhaNome}</small>
                        </Link>
                      </td>
                      <td>
                        {m.enviadaEm
                          ? formatDateTime(m.enviadaEm)
                          : m.agendadaPara
                          ? `Agendada: ${formatDateTime(m.agendadaPara)}`
                          : '—'}
                      </td>
                      <td>
                        <StatusBadge status={m.status} />
                        {m.resposta && (
                          <>
                            <br />
                            <small className="muted">“{m.resposta}”</small>
                          </>
                        )}
                        {m.erro && m.status === 'falhou' && (
                          <>
                            <br />
                            <small className="muted">{m.erro}</small>
                          </>
                        )}
                      </td>
                      <td>
                        {m.status === 'na_fila' && m.prioridade === 0 && (
                          <ConfirmButton
                            label="Adiantar"
                            confirmLabel="Enviar à frente da fila"
                            onConfirm={() =>
                              sendMessageNow(m.id)
                                .then(() => {
                                  setAviso('Envio adiantado: sai à frente da fila, dentro do horário de envio.');
                                  return load();
                                })
                                .catch((err: Error) => setErro(err.message))
                            }
                          />
                        )}
                        {m.status === 'na_fila' && m.prioridade > 0 && <small className="muted">Na frente da fila</small>}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section>
        </div>
      </div>
    </div>
  );
}
