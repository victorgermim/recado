'use client';

import React, { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { CADENCE_CONFIG, CadenceType, formatPhone } from '@recado/shared';
import { ChatwootInboxItem, useApp } from '@/context/AppContext';
import { formatDateTime } from '@/lib/formatters';
import { CustomSelect } from '@/components/CustomSelect';
import { NumberInput } from '@/components/NumberInput';
import {
  addOptOut,
  createSender,
  fetchOptOuts,
  OptOutItem,
  isMockSender,
  refreshSender,
  removeOptOut,
  removeSender,
  SENDER_SITUATION_LABELS,
  SenderItem,
  senderSituation,
  updateSender,
} from '@/lib/senders';

const SITUATION_BADGE: Record<string, string> = {
  enviando: 'selo-lido',
  pausado: 'selo-incerto',
  desligado: 'selo-na_fila',
  desconectado: 'selo-falhou',
};

function limitLabel(s: SenderItem) {
  return s.limiteDiario ? `${s.enviadasHoje} / ${s.limiteDiario}` : `${s.enviadasHoje} (sem limite)`;
}

/** Canais de envio: o principal (tela acima) e os extras, cada um uma caixa do Chatwoot (ou mock na demo). */
export function SendersPanel() {
  const { listChatwootInboxes, isAdmin, refreshSenders } = useApp();
  const [numeros, setNumeros] = useState<SenderItem[]>([]);
  const [erro, setErro] = useState('');
  const [aviso, setAviso] = useState('');
  const [busy, setBusy] = useState<string | null>(null);

  const [inboxes, setInboxes] = useState<ChatwootInboxItem[]>([]);
  const [novoInbox, setNovoInbox] = useState('');
  const [novaCadencia, setNovaCadencia] = useState<CadenceType>('segura');
  const [novoLimite, setNovoLimite] = useState('');

  // Mesma leitura da lateral: o selo do menu muda junto com o que a tela mostra.
  const load = useCallback(async () => {
    setNumeros(await refreshSenders());
  }, [refreshSenders]);

  useEffect(() => {
    load().catch((err: Error) => setErro(err.message));
  }, [load]);

  async function run<T>(key: string, fn: () => Promise<T>, ok?: string) {
    setBusy(key);
    setErro('');
    setAviso('');
    try {
      const res = await fn();
      await load();
      if (ok) setAviso(ok);
      return res;
    } catch (err) {
      setErro((err as Error).message);
      return undefined;
    } finally {
      setBusy(null);
    }
  }

  async function handleListInboxes() {
    await run('inboxes', async () => {
      const list = await listChatwootInboxes();
      const used = new Set(numeros.map((n) => n.inboxId));
      const livres = list.filter((ib) => !used.has(String(ib.id)));
      setInboxes(livres);
      setNovoInbox(livres[0] ? String(livres[0].id) : '');
      if (livres.length === 0) throw new Error('Todas as caixas da conta já estão cadastradas como canal.');
    });
  }

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    const limite = novoLimite.trim() ? Number(novoLimite) : null;
    const res = await run('add', () =>
      createSender({ inboxId: novoInbox, cadenciaPadrao: novaCadencia, limiteDiario: limite })
    );
    if (res) {
      setInboxes([]);
      setNovoInbox('');
      setNovoLimite('');
      setAviso(
        res.numero.status === 'CONNECTED'
          ? `${res.numero.nomeCaixa} adicionado e pronto para enviar.`
          : `${res.numero.nomeCaixa} adicionado, mas o Chatwoot pede nova autorização da caixa.`
      );
    }
  }

  async function handleLimit(s: SenderItem, value: string) {
    const limite = value.trim() ? Number(value) : null;
    if (limite === s.limiteDiario) return;
    if (limite !== null && (!Number.isInteger(limite) || limite < 1)) {
      setErro('O limite diário precisa ser um número inteiro maior que zero (ou vazio para sem limite).');
      return;
    }
    await run(`lim-${s.id}`, () => updateSender(s.id, { limiteDiario: limite }), 'Limite diário atualizado.');
  }

  return (
    <section className="cartao" style={{ marginTop: 16 }} aria-labelledby="numeros-titulo">
      <div className="cartao-topo" style={{ padding: 0, marginBottom: 12 }}>
        <h2 id="numeros-titulo" style={{ fontSize: 18 }}>
          Todos os canais ({numeros.length})
        </h2>
        <Link className="link pequeno" href="/uso-responsavel">
          Uso responsável e capacidade →
        </Link>
      </div>
      <p className="muted pequeno" style={{ marginBottom: 12 }}>
        Cada canal tem ritmo e limite diário próprios. Todos puxam da mesma fila; o cliente fica com o
        canal que falou com ele primeiro.
      </p>

      {erro && (
        <p className="tag-erro bloco" role="alert">
          {erro}
        </p>
      )}
      {aviso && (
        <p className="tag-ok bloco" role="status">
          {aviso}
        </p>
      )}

      {numeros.length > 0 && (
        <div className="tabela-rolagem tabela-numeros-wrap">
          <table className="tabela tabela-numeros">
            <thead>
              <tr>
                <th>Canal</th>
                <th>Situação</th>
                <th>Ritmo</th>
                <th className="num">Enviadas hoje</th>
                <th>Limite diário</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>
              {numeros.map((s) => {
                const situacao = senderSituation(s);
                return (
                  <tr key={s.id}>
                    <td>
                      <strong>{s.nomeCaixa}</strong>
                      <small className="muted bloco">
                        {s.principal ? 'Principal · ' : ''}
                        {isMockSender(s) ? 'Demonstração (mock)' : `Caixa #${s.inboxId}`}
                        {s.numero ? ` · ${s.numero}` : ''} · {s.contatos} clientes
                      </small>
                    </td>
                    <td>
                      <span className={`selo ${SITUATION_BADGE[situacao]}`}>
                        {SENDER_SITUATION_LABELS[situacao]}
                      </span>
                      {s.pausaMotivo && <small className="muted bloco">{s.pausaMotivo}</small>}
                      {situacao === 'pausado' && s.proximoEnvioEm && (
                        <small className="muted bloco">volta às {formatDateTime(s.proximoEnvioEm)}</small>
                      )}
                    </td>
                    <td>
                      <CustomSelect
                        ariaLabel={`Ritmo do canal ${s.nomeCaixa}`}
                        value={s.cadenciaPadrao}
                        disabled={busy !== null || !isAdmin}
                        style={{ minWidth: 138, maxWidth: 155 }}
                        onChange={(val) =>
                          void run(
                            `cad-${s.id}`,
                            () => updateSender(s.id, { cadenciaPadrao: val as CadenceType }),
                            'Ritmo atualizado.'
                          )
                        }
                        options={Object.entries(CADENCE_CONFIG).map(([key, cfg]) => ({
                          value: key,
                          label: cfg.rotulo.split(' (')[0],
                        }))}
                      />
                    </td>
                    <td className="num">{limitLabel(s)}</td>
                    <td>
                      <NumberInput
                        key={`${s.id}-${s.limiteDiario ?? ''}`}
                        ariaLabel={`Limite diário do canal ${s.nomeCaixa}`}
                        min={1}
                        step={50}
                        placeholder="Livre"
                        disabled={!isAdmin}
                        defaultValue={s.limiteDiario != null ? String(s.limiteDiario) : ''}
                        compact
                        onBlurValue={(val) => void handleLimit(s, val)}
                      />
                    </td>
                    <td>
                      <div className="linha-acoes" style={{ gap: 6, flexWrap: 'wrap' }}>
                        {isAdmin && situacao === 'pausado' && (
                          <button
                            type="button"
                            className="btn-sec"
                            disabled={busy !== null}
                            onClick={() =>
                              void run(`ret-${s.id}`, () => updateSender(s.id, { retomar: true }), 'Envio retomado.')
                            }
                          >
                            Retomar agora
                          </button>
                        )}
                        {isAdmin && s.status === 'CONNECTED' && (
                          <button
                            type="button"
                            className="btn-sec"
                            disabled={busy !== null}
                            onClick={() =>
                              void run(
                                `atv-${s.id}`,
                                () => updateSender(s.id, { ativo: !s.ativo }),
                                s.ativo ? 'Canal desligado: não envia até ser ligado.' : 'Canal ligado.'
                              )
                            }
                          >
                            {s.ativo ? 'Desligar' : 'Ligar'}
                          </button>
                        )}
                        {s.status !== 'CONNECTED' && (
                          <button
                            type="button"
                            className="btn-sec"
                            disabled={busy !== null}
                            onClick={() =>
                              void run(`ref-${s.id}`, () => refreshSender(s.id), 'Canal conferido no provedor.')
                            }
                          >
                            {busy === `ref-${s.id}` ? 'Conferindo…' : 'Conferir agora'}
                          </button>
                        )}
                        {isAdmin && !s.principal && (
                          <button
                            type="button"
                            className="btn-sec"
                            disabled={busy !== null}
                            onClick={() =>
                              void run(`del-${s.id}`, () => removeSender(s.id), 'Canal removido.')
                            }
                          >
                            Remover
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      {isAdmin && (
      <form onSubmit={handleAdd} style={{ marginTop: 16 }}>
        <h3 style={{ marginTop: 0 }}>Adicionar outra caixa do Chatwoot</h3>
        <p className="muted pequeno" style={{ marginBottom: 10 }}>
          Vincule outra caixa de API da mesma conta (ex.: uma por unidade ou marca).
        </p>
        {inboxes.length === 0 ? (
          <button
            type="button"
            className="btn-sec"
            disabled={busy !== null}
            onClick={() => void handleListInboxes()}
          >
            {busy === 'inboxes' ? 'Buscando…' : 'Buscar caixas disponíveis'}
          </button>
        ) : (
          <>
            <div className="grade-dupla">
              <label className="campo">
                <span>Caixa disponível</span>
                <CustomSelect
                  value={novoInbox}
                  onChange={(val) => setNovoInbox(val)}
                  options={inboxes.map((ib) => ({
                    value: String(ib.id),
                    label: `#${ib.id} · ${ib.nomeCaixa}`,
                  }))}
                />
              </label>
              <label className="campo">
                <span>Ritmo</span>
                <CustomSelect
                  value={novaCadencia}
                  onChange={(val) => setNovaCadencia(val as CadenceType)}
                  options={Object.entries(CADENCE_CONFIG).map(([key, cfg]) => ({
                    value: key,
                    label: cfg.rotulo,
                  }))}
                />
              </label>
            </div>
            <label className="campo">
              <span>Limite diário (opcional)</span>
              <NumberInput
                min={1}
                step={50}
                placeholder="Ex.: 500 (teto de volume e custo)"
                value={novoLimite}
                onChange={(val) => setNovoLimite(val)}
              />
            </label>
            <div className="linha-acoes">
              <button type="submit" className="btn" disabled={!novoInbox || busy !== null}>
                {busy === 'add' ? 'Adicionando…' : 'Adicionar canal'}
              </button>
              <button type="button" className="btn-sec" onClick={() => setInboxes([])}>
                Cancelar
              </button>
            </div>
          </>
        )}
      </form>
      )}

      <OptOutList podeLiberar={isAdmin} />
    </section>
  );
}

/** Clientes que pediram para não receber (resposta "SAIR", "PARAR"...) ou registrados à mão. */
function OptOutList({ podeLiberar }: { podeLiberar: boolean }) {
  const [lista, setLista] = useState<OptOutItem[]>([]);
  const [total, setTotal] = useState(0);
  const [telefone, setTelefone] = useState('');
  const [msg, setMsg] = useState('');

  const load = useCallback(async () => {
    const res = await fetchOptOuts();
    setLista(res.contatos);
    setTotal(res.total);
  }, []);

  useEffect(() => {
    load().catch(() => {});
  }, [load]);

  async function handleAdd(e: React.FormEvent) {
    e.preventDefault();
    try {
      const res = await addOptOut(telefone);
      setTelefone('');
      setMsg(
        res.canceladas
          ? `Registrado. ${res.canceladas} mensagem(ns) na fila foram canceladas.`
          : 'Registrado: este telefone não recebe mais mensagens.'
      );
      await load();
    } catch (err) {
      setMsg((err as Error).message);
    }
  }

  async function handleRemove(tel: string) {
    try {
      await removeOptOut(tel);
      setMsg('Telefone liberado para receber mensagens de novo.');
      await load();
    } catch (err) {
      setMsg((err as Error).message);
    }
  }

  return (
    <details className="avancado" style={{ marginTop: 16 }}>
      <summary>
        <span>Pediram para não receber ({total})</span>
        <span>▾</span>
      </summary>
      <div className="avancado-corpo" style={{ display: 'block' }}>
        <p className="muted pequeno" style={{ marginBottom: 10, lineHeight: 1.5 }}>
          Quem responde &quot;SAIR&quot;, &quot;PARAR&quot; ou &quot;não quero receber&quot; entra aqui
          automaticamente e é tirado de todas as filas.
        </p>
        {msg && <p className="tag-ok bloco">{msg}</p>}
        <form onSubmit={handleAdd} className="linha-acoes" style={{ marginBottom: 12 }}>
          <input
            aria-label="Telefone para não receber mensagens"
            placeholder="Telefone com DDD"
            value={telefone}
            onChange={(e) => setTelefone(e.target.value)}
          />
          <button type="submit" className="btn-sec" disabled={!telefone.trim()}>
            Registrar pedido
          </button>
        </form>
        {lista.length === 0 ? (
          <p className="muted pequeno">Ninguém pediu para sair até agora.</p>
        ) : (
          <ul className="motivos">
            {lista.map((c) => (
              <li key={c.telefone} style={{ justifyContent: 'space-between' }}>
                <div>
                  <strong style={{ display: 'block', fontSize: 13.5 }}>
                    {c.nome || formatPhone(c.telefone)}
                  </strong>
                  <small className="muted">
                    {formatPhone(c.telefone)}
                    {c.optOutEm ? ` · ${formatDateTime(c.optOutEm)}` : ''}
                    {c.mensagem ? ` · “${c.mensagem}”` : ''}
                  </small>
                </div>
                {podeLiberar && (
                  <button type="button" className="btn-sec" onClick={() => void handleRemove(c.telefone)}>
                    Liberar
                  </button>
                )}
              </li>
            ))}
          </ul>
        )}
      </div>
    </details>
  );
}
