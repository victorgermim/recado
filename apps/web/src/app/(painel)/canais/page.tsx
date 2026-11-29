'use client';

import React, { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import { CADENCE_CONFIG, CadenceType } from '@recado/shared';
import { ChatwootInboxItem, useApp } from '@/context/AppContext';
import { API_URL, apiRequest } from '@/lib/api';
import { brand } from '@/lib/brand';
import { formatDateTime, PageHeader } from '@/components/UiHelpers';
import { SendersPanel } from '@/components/SendersPanel';
import { BrandLogo } from '@/components/BrandLogo';
import { CustomSelect } from '@/components/CustomSelect';

interface OperatorItem {
  id: string;
  name: string;
  email: string;
  role: string;
  createdAt: string;
  /** false: criado ou zerado pelo banco, ainda não fez o primeiro acesso. */
  senhaDefinida: boolean;
}

/**
 * Canais de envio. O envio passa por um adaptador (MessageChannel): o canal de demonstração
 * (mock) não manda nada para fora; o canal do Chatwoot envia por uma caixa de API, de preferência
 * ligada à WhatsApp Business Platform oficial (Cloud API).
 */
export default function CanaisPage() {
  const router = useRouter();
  const {
    user,
    canal,
    chatwootFormConfig,
    usarCanalDemo,
    listChatwootInboxes,
    connectRealChatwoot,
    desligarCanal,
    restaurarDemo,
    appConfig,
    isAdmin,
  } = useApp();

  const [url, setUrl] = useState(chatwootFormConfig.url);
  const [accountId, setAccountId] = useState(chatwootFormConfig.accountId);
  const [inboxId, setInboxId] = useState(chatwootFormConfig.inboxId);
  const [token, setToken] = useState('');
  const [cadenciaPadrao, setCadenciaPadrao] = useState<CadenceType>(chatwootFormConfig.cadenciaPadrao);
  const [statusMsg, setStatusMsg] = useState('');
  const [statusOkMsg, setStatusOkMsg] = useState('');
  const [inboxes, setInboxes] = useState<ChatwootInboxItem[]>([]);
  const [loadingInboxes, setLoadingInboxes] = useState(false);
  const [demoBusy, setDemoBusy] = useState(false);

  const [operators, setOperators] = useState<OperatorItem[]>([]);
  const [opMsg, setOpMsg] = useState('');

  const [resetMsg, setResetMsg] = useState('');
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [webhookBusy, setWebhookBusy] = useState(false);
  const [webhookNotice, setWebhookNotice] = useState('');

  useEffect(() => {
    setUrl(chatwootFormConfig.url);
    setAccountId(chatwootFormConfig.accountId);
    setInboxId(chatwootFormConfig.inboxId);
    setCadenciaPadrao(chatwootFormConfig.cadenciaPadrao);
  }, [chatwootFormConfig]);

  useEffect(() => {
    if (!isAdmin) return;
    apiRequest<{ users: OperatorItem[] }>('/users')
      .then((res) => setOperators(res.users))
      .catch(() => {});
  }, [isAdmin]);

  // Exibição apenas (segredo mascarado). A URL completa só é buscada ao copiar.
  const webhookUrl = appConfig.webhookUrl ?? `${API_URL}/webhooks/chatwoot`;
  const isMock = canal?.provider === 'mock';

  async function handleUsarDemo() {
    setDemoBusy(true);
    try {
      await usarCanalDemo();
    } finally {
      setDemoBusy(false);
    }
  }

  async function handleListInboxes() {
    setLoadingInboxes(true);
    setStatusMsg('');
    setStatusOkMsg('');
    try {
      const list = await listChatwootInboxes({
        url: url || undefined,
        accountId: accountId || undefined,
        token: token || undefined,
      });
      setInboxes(list);
      if (list.length === 0) setStatusMsg('Nenhuma caixa encontrada nesta conta do Chatwoot.');
    } catch (err: any) {
      setStatusMsg(err?.message || 'Não foi possível buscar as caixas da conta.');
    } finally {
      setLoadingInboxes(false);
    }
  }

  async function handleConnectChatwoot() {
    setStatusMsg('testando');
    setStatusOkMsg('');
    try {
      const res = await connectRealChatwoot({ url, accountId, inboxId, token: token || undefined, cadenciaPadrao });
      setStatusMsg('');
      setStatusOkMsg(
        res.disponivel
          ? 'Caixa validada: o canal está pronto para enviar.'
          : 'Caixa encontrada, mas o Chatwoot pede nova autorização dela. Reautorize a caixa no Chatwoot.'
      );
    } catch (err: any) {
      setStatusMsg(err?.message || 'Não foi possível validar os dados da caixa.');
    }
  }

  async function handleDeleteOperator(id: string) {
    try {
      await apiRequest(`/users/${id}`, { method: 'DELETE' });
      setOperators((prev) => prev.filter((u) => u.id !== id));
    } catch (err: any) {
      setOpMsg(err?.message || 'Erro ao remover acesso.');
    }
  }

  async function handleResetDemo() {
    await restaurarDemo();
    setResetMsg('Dados de demonstração restaurados.');
  }

  async function handleCopyWebhook() {
    try {
      const { url: full } = await apiRequest<{ url: string }>('/whatsapp/chatwoot/webhook-url');
      await navigator.clipboard.writeText(full);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 2000);
    } catch {
      // Ignora se o navegador restringir a área de transferência sem HTTPS
    }
  }

  async function handleEnsureWebhook() {
    setWebhookBusy(true);
    setWebhookNotice('');
    try {
      const res = await apiRequest<{ id: number; criado: boolean }>('/whatsapp/chatwoot/webhook', {
        method: 'POST',
        body: JSON.stringify({}),
      });
      setWebhookNotice(
        res.criado ? 'Recebimento automático de respostas ativado.' : 'O recebimento automático de respostas já está ativo.'
      );
    } catch (err: any) {
      setWebhookNotice(`Erro: ${err?.message || 'Não foi possível ativar o recebimento automático.'}`);
    } finally {
      setWebhookBusy(false);
    }
  }

  return (
    <div className="tela">
      <PageHeader
        titulo="Canais de envio"
        sub="Por onde as mensagens saem: uma caixa de API do Chatwoot ou o canal de demonstração."
      />

      {canal ? (
        <section className="cartao">
          <div className="conectado-topo">
            <div className="celular-avatar grande">
              <BrandLogo variant="dark" />
            </div>
            <div>
              <h2>{canal.nomeCaixa || `Canal de ${brand.nome}`}</h2>
              <p className="mono muted" style={{ marginTop: 3 }}>
                {canal.numero}
              </p>
            </div>
            <span className="selo selo-lido">{isMock ? 'Demonstração · nada sai daqui' : 'Chatwoot conectado'}</span>
          </div>

          <dl className="resumo">
            <div>
              <dt>Situação</dt>
              <dd style={{ color: 'var(--ok)' }}>Pronto para enviar</dd>
            </div>
            <div>
              <dt>Ritmo</dt>
              <dd>{CADENCE_CONFIG[canal.cadenciaPadrao].rotulo.split(' (')[0]}</dd>
            </div>
            <div>
              <dt>Provedor</dt>
              <dd>{isMock ? 'Canal mock (simulado)' : `Chatwoot · caixa #${canal.inboxId}`}</dd>
            </div>
            <div>
              <dt>Conectado em</dt>
              <dd>{formatDateTime(canal.conectadoEm)}</dd>
            </div>
          </dl>

          {isMock && (
            <p className="tag-aviso bloco" style={{ marginTop: 12 }}>
              O canal de demonstração passa pela fila de verdade (ritmo, janela, limite diário e
              retentativas), mas só simula entrega, leitura e respostas. Para enviar de verdade,
              ligue uma caixa do Chatwoot abaixo.
            </p>
          )}

          <div className="linha-acoes">
            <button type="button" className="btn" onClick={() => router.push('/novo')}>
              + Novo envio
            </button>
            {isAdmin && (
              <button type="button" className="btn-sec" onClick={() => void desligarCanal()}>
                Desligar canal
              </button>
            )}
          </div>
        </section>
      ) : (
        <section className="cartao">
          <span className="selo selo-respondido" style={{ marginBottom: 12 }}>
            Nenhum canal conectado
          </span>
          <h2 style={{ fontSize: 22, marginBottom: 8 }}>Ligue um canal de envio</h2>
          <p className="muted" style={{ lineHeight: 1.55 }}>
            Recomendado: uma caixa do Chatwoot ligada à <b>WhatsApp Business Platform oficial (Cloud API)</b>.
            As respostas dos clientes caem nessa caixa, onde a equipe atende, e o status de cada
            mensagem volta para cá. Enquanto não houver canal, os envios esperam na fila.
          </p>
          <div className="linha-acoes" style={{ marginTop: 18 }}>
            {appConfig.demoMode && isAdmin && (
              <button type="button" className="btn" disabled={demoBusy} onClick={() => void handleUsarDemo()}>
                {demoBusy ? 'Ligando…' : 'Usar canal de demonstração'}
              </button>
            )}
            <Link className="link" href="/uso-responsavel">
              Como usar com responsabilidade →
            </Link>
          </div>
        </section>
      )}

      <SendersPanel />

      {isAdmin && (
        <details className="avancado" open={!canal && chatwootFormConfig.hasToken}>
          <summary>
            <span>Conectar uma caixa do Chatwoot</span>
            <span>▾</span>
          </summary>
          <div className="avancado-corpo">
            <div>
              <h3 style={{ marginTop: 0 }}>1. Caixa de API do Chatwoot</h3>
              <p className="muted pequeno" style={{ marginBottom: 14 }}>
                Endereço, conta, caixa e a chave de acesso (api_access_token) de um administrador.
                A chave fica criptografada no banco.
              </p>

              <label className="campo">
                <span>Endereço do Chatwoot</span>
                <input value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://chatwoot.exemplo.com" />
              </label>

              <div className="grade-dupla">
                <label className="campo">
                  <span>Código da conta</span>
                  <input value={accountId} onChange={(e) => setAccountId(e.target.value.trim())} />
                </label>
                <label className="campo">
                  <span>Código da caixa</span>
                  <input value={inboxId} onChange={(e) => setInboxId(e.target.value.trim())} />
                </label>
              </div>

              <label className="campo">
                <span>Chave de acesso</span>
                <input
                  type="password"
                  value={token}
                  onChange={(e) => setToken(e.target.value.trim())}
                  placeholder={chatwootFormConfig.hasToken ? '•••••••• (chave já configurada)' : 'Cole a chave de acesso'}
                />
              </label>

              {inboxes.length > 0 && (
                <label className="campo">
                  <span>Caixas encontradas na conta</span>
                  <CustomSelect
                    value={inboxId}
                    onChange={(val) => setInboxId(val)}
                    options={inboxes.map((ib) => ({ value: String(ib.id), label: `#${ib.id} · ${ib.nomeCaixa}` }))}
                  />
                </label>
              )}

              <label className="campo">
                <span>Ritmo padrão do canal</span>
                <CustomSelect
                  value={cadenciaPadrao}
                  onChange={(val) => setCadenciaPadrao(val as CadenceType)}
                  options={Object.entries(CADENCE_CONFIG).map(([key, cfg]) => ({ value: key, label: cfg.rotulo }))}
                />
              </label>

              {statusMsg && statusMsg !== 'testando' && <p className="tag-erro bloco">{statusMsg}</p>}
              {statusOkMsg && <p className="tag-ok bloco">{statusOkMsg}</p>}

              <div className="linha-acoes" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn-escura"
                  disabled={!url || (!token && !chatwootFormConfig.hasToken) || statusMsg === 'testando'}
                  onClick={() => void handleConnectChatwoot()}
                >
                  {statusMsg === 'testando' ? 'Validando…' : 'Salvar e validar caixa'}
                </button>
                <button
                  type="button"
                  className="btn-sec"
                  disabled={!url || (!token && !chatwootFormConfig.hasToken) || loadingInboxes}
                  onClick={() => void handleListInboxes()}
                >
                  {loadingInboxes ? 'Buscando…' : 'Buscar caixas da conta'}
                </button>
              </div>
            </div>

            <div>
              <h3 style={{ marginTop: 0 }}>2. Recebimento automático de respostas</h3>
              <p className="muted pequeno" style={{ marginBottom: 12, lineHeight: 1.5 }}>
                Cadastra no Chatwoot o webhook que traz entregas, leituras, respostas e pedidos de
                saída (&quot;SAIR&quot;) em tempo real:
              </p>
              <div className="webhook-caixa">
                <code>{webhookUrl}</code>
                <button type="button" className="btn-mini" onClick={() => void handleCopyWebhook()}>
                  {copiedWebhook ? '✓ Copiado!' : 'Copiar endereço'}
                </button>
              </div>
              <div className="linha-acoes" style={{ marginTop: 10 }}>
                <button
                  type="button"
                  className="btn-sec"
                  disabled={webhookBusy || !chatwootFormConfig.hasToken}
                  onClick={() => void handleEnsureWebhook()}
                >
                  {webhookBusy ? 'Ativando…' : 'Ativar recebimento automático'}
                </button>
              </div>
              {webhookNotice && (
                <p className={webhookNotice.startsWith('Erro:') ? 'tag-erro bloco' : 'tag-ok bloco'} style={{ marginTop: 10 }}>
                  {webhookNotice}
                </p>
              )}
              {appConfig.webhookSecretConfigurado === false && (
                <p className="tag-aviso bloco" style={{ marginTop: 10 }}>
                  Chave de segurança do webhook não configurada. Em produção ela é obrigatória.
                </p>
              )}
            </div>
          </div>
        </details>
      )}

      {isAdmin && (
        <details className="avancado" style={{ marginTop: 16 }}>
          <summary>
            <span>
              Equipe e acessos ({operators.length} {operators.length === 1 ? 'pessoa' : 'pessoas'})
            </span>
            <span>▾</span>
          </summary>
          <div className="avancado-corpo">
            <div>
              <h3 style={{ marginTop: 0 }}>Quem tem acesso</h3>
              <ul className="motivos" style={{ marginTop: 10 }}>
                {operators.map((op) => (
                  <li key={op.id} style={{ justifyContent: 'space-between' }}>
                    <div>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                        <strong style={{ fontSize: 13.5 }}>{op.name}</strong>
                        {!op.senhaDefinida && <span className="selo selo-na_fila">Aguardando primeiro acesso</span>}
                      </div>
                      <small className="muted">{op.email}</small>
                    </div>
                    {user?.id !== op.id && (
                      <button type="button" className="btn-mini" onClick={() => void handleDeleteOperator(op.id)}>
                        Remover acesso
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              {opMsg && <p className="tag-erro bloco">{opMsg}</p>}
            </div>

            <div>
              <h3 style={{ marginTop: 0 }}>Novos acessos e senhas esquecidas</h3>
              <p className="muted pequeno" style={{ lineHeight: 1.5 }}>
                Por segurança, o painel não cria usuários nem redefine senhas. Isso é feito direto no
                banco de dados: a pessoa entra com a senha provisória e define a própria no primeiro
                acesso. O passo a passo está em <code>docs/usuarios-e-acessos.md</code>.
              </p>
            </div>
          </div>
        </details>
      )}

      {resetMsg && (
        <p className="tag-ok bloco" style={{ marginTop: 16 }}>
          {resetMsg}
        </p>
      )}

      {appConfig.demoMode && isAdmin && (
        <p className="rodape-demo">
          <button type="button" className="link" onClick={() => void handleResetDemo()}>
            Restaurar dados de demonstração
          </button>
        </p>
      )}
    </div>
  );
}
