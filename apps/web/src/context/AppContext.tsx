'use client';

import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import {
  AutomationId,
  CadenceType,
  CanalType,
  TemplateCategory,
  TemplateStatus,
} from '@recado/shared';
import { apiRequest, clearLegacyStoredToken, revokeSession } from '@/lib/api';
import type { CampaignMessageItem, CampaignSummary } from '@/lib/campaigns';
import { fetchSenders, type SenderItem } from '@/lib/senders';

export type { CampaignMessageItem, CampaignSummary };

/** Tentativas extras de conferir a sessão quando a API falha por motivo cliente. */
const SESSION_CHECK_RETRIES = 3;
/** Compatibilidade: a lista agora traz só o resumo (com contadores), sem as mensagens. */
export type CampaignItem = CampaignSummary;

export interface AuthUser {
  id: string;
  name: string;
  email: string;
  role: string;
  /** Entrou com a senha provisória: o painel só libera depois de definir a própria. */
  trocarSenha?: boolean;
}

/** Canal principal de envio (adaptador MessageChannel na API): `mock` na demo ou `chatwoot`. */
export interface CanalConnection {
  provider: 'mock' | 'chatwoot' | string;
  /** Nulo no canal mock. */
  url: string | null;
  accountId: string;
  inboxId: string;
  cadenciaPadrao: CadenceType;
  nomeCaixa: string;
  numero: string;
  conectadoEm: number;
  /** Motivo de o canal estar pausado pelo worker (ex.: falhas seguidas no provedor). */
  pausaMotivo?: string;
  proximoEnvioEm?: number;
}

export interface WhatsappFormConfig {
  url: string;
  accountId: string;
  inboxId: string;
  cadenciaPadrao: CadenceType;
  hasToken: boolean;
}

export interface ChatwootInboxItem {
  id: number;
  nomeCaixa: string;
  numero: string;
  provider: string;
  channelType: string;
  reautorizar: boolean;
}

export interface TemplateItem {
  id?: string;
  nome: string;
  titulo: string;
  canal: CanalType;
  categoria: TemplateCategory;
  status: TemplateStatus;
  idioma: string;
  corpo: string;
  variaveis: string[];
}

export interface AutomationRule {
  id: AutomationId;
  ativa: boolean;
  titulo: string;
  descricao: string;
  referencia: 'checkin' | 'checkout';
  direcao: 'antes' | 'depois';
  dias: number;
  horario: string;
  templateNome: string;
}

export interface AppConfig {
  demoMode: boolean;
  janelaEnvio: { inicio: string; fim: string } | null;
  fuso: string;
  /** Só vem para administradores, com o segredo mascarado (a URL completa vem sob demanda). */
  webhookUrl?: string;
  webhookSecretConfigurado?: boolean;
}

interface AppContextValue {
  user: AuthUser | null;
  loadingAuth: boolean;
  loadingData: boolean;
  canal: CanalConnection | null;
  chatwootFormConfig: WhatsappFormConfig;
  templates: TemplateItem[];
  regras: AutomationRule[];
  appConfig: AppConfig;
  isAdmin: boolean;
  atualizarPerfil: (name: string) => Promise<void>;
  trocarSenha: (senhaAtual: string, novaSenha: string) => Promise<void>;
  /** Números com envio pausado ou desconectado, e o motivo. */
  pausas: Array<{ id: string; nome: string; motivo: string }>;
  /** Todos os canais de envio (principal e extras). Nulo até a primeira leitura. */
  senders: SenderItem[] | null;
  /** Relê os números e devolve a lista nova (a tela de números usa a mesma fonte da lateral). */
  refreshSenders: () => Promise<SenderItem[]>;
  login: (email: string, password: string) => Promise<void>;
  logout: () => void;
  refreshAll: () => Promise<void>;
  pollWhatsappStatus: () => Promise<void>;
  /** Liga o canal de demonstração (só com DEMO_MODE). */
  usarCanalDemo: () => Promise<void>;
  listChatwootInboxes: (payload?: {
    url?: string;
    accountId?: string;
    token?: string;
  }) => Promise<ChatwootInboxItem[]>;
  connectRealChatwoot: (payload: {
    url: string;
    accountId: string;
    inboxId: string;
    token?: string;
    cadenciaPadrao: CadenceType;
  }) => Promise<{ disponivel: boolean }>;
  desligarCanal: () => Promise<void>;
  createTemplate: (payload: {
    titulo: string;
    categoria: TemplateCategory;
    canal: CanalType;
    corpo: string;
    variaveis: string[];
  }) => Promise<TemplateItem>;
  updateTemplate: (
    nome: string,
    patch: {
      titulo?: string;
      categoria?: TemplateCategory;
      status?: 'PRONTO' | 'APPROVED' | 'PAUSED';
      corpo?: string;
      variaveis?: string[];
    }
  ) => Promise<TemplateItem>;
  deleteTemplate: (nome: string) => Promise<void>;
  atualizarRegra: (
    id: AutomationId,
    patch: Partial<Pick<AutomationRule, 'ativa' | 'dias' | 'horario' | 'templateNome'>>
  ) => Promise<void>;
  criarCampanhas: (payloads: Array<Record<string, any>>) => Promise<CampaignSummary[]>;
  iniciarAgendadaAgora: (id: string, tipo?: 'boas_vindas' | 'volte_sempre') => Promise<CampaignSummary>;
  reenviarFalhas: (id: string) => Promise<number>;
  restaurarDemo: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [user, setUser] = useState<AuthUser | null>(null);
  const [loadingAuth, setLoadingAuth] = useState(true);
  const [loadingData, setLoadingData] = useState(false);

  const [canal, setCanal] = useState<CanalConnection | null>(null);
  const [chatwootFormConfig, setChatwootFormConfig] = useState<WhatsappFormConfig>({
    url: '',
    accountId: '1',
    inboxId: '',
    cadenciaPadrao: 'segura',
    hasToken: false,
  });
  const [templates, setTemplates] = useState<TemplateItem[]>([]);
  const [regras, setRegras] = useState<AutomationRule[]>([]);
  const [pausas, setPausas] = useState<Array<{ id: string; nome: string; motivo: string }>>([]);
  const [senders, setSenders] = useState<SenderItem[] | null>(null);
  const [appConfig, setAppConfig] = useState<AppConfig>({
    demoMode: false,
    janelaEnvio: null,
    fuso: 'America/Sao_Paulo',
  });

  const refreshSenders = useCallback(async () => {
    const res = await fetchSenders();
    const lista = res.numeros ?? [];
    setSenders(lista);
    return lista;
  }, []);

  const pollWhatsappStatus = useCallback(async () => {
    const [waRes] = await Promise.all([
      apiRequest<{
        canal: CanalConnection | null;
        config: WhatsappFormConfig;
        pausas?: Array<{ id: string; nome: string; motivo: string }>;
      }>('/whatsapp/status'),
      // Falha na lista de números não derruba o status: a lateral fica com a última leitura.
      refreshSenders().catch(() => undefined),
    ]);
    setCanal(waRes.canal);
    setPausas(waRes.pausas ?? []);
    if (waRes.config) setChatwootFormConfig(waRes.config);
  }, [refreshSenders]);

  const refreshAll = useCallback(async () => {
    setLoadingData(true);
    try {
      const [waRes, tplRes, autoRes, cfgRes] = await Promise.all([
        apiRequest<{
          canal: CanalConnection | null;
          config: WhatsappFormConfig;
          pausas?: Array<{ id: string; nome: string; motivo: string }>;
        }>('/whatsapp/status'),
        apiRequest<{ templates: TemplateItem[] }>('/templates'),
        apiRequest<{ regras: AutomationRule[] }>('/automations'),
        apiRequest<AppConfig>('/config'),
        refreshSenders().catch(() => undefined),
      ]);
      setAppConfig(cfgRes);
      setCanal(waRes.canal);
      setPausas(waRes.pausas ?? []);
      if (waRes.config) setChatwootFormConfig(waRes.config);
      setTemplates(tplRes.templates);
      setRegras(autoRes.regras);
    } finally {
      setLoadingData(false);
    }
  }, [refreshSenders]);

  useEffect(() => {
    clearLegacyStoredToken();
    let cancelled = false;
    // Só 401 (sessão inexistente, vencida ou revogada) manda para o login. Falha cliente
    // (429, 5xx, rede) tenta de novo: o cookie continua válido e a pessoa não perde o que fazia.
    const checkSession = async (attempt: number): Promise<void> => {
      try {
        const res = await apiRequest<{ user: AuthUser }>('/auth/me');
        if (cancelled) return;
        setUser(res.user);
        // Com senha provisória a API recusa tudo além da troca: carrega os dados depois dela.
        if (!res.user.trocarSenha) await refreshAll();
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (!cancelled && status !== 401 && attempt < SESSION_CHECK_RETRIES) {
          await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)));
          return checkSession(attempt + 1);
        }
        if (!cancelled) setUser(null);
      }
    };
    void checkSession(0).finally(() => {
      if (!cancelled) setLoadingAuth(false);
    });
    return () => {
      cancelled = true;
    };
  }, [refreshAll]);

  const login = useCallback(
    async (email: string, password: string) => {
      clearLegacyStoredToken();
      const res = await apiRequest<{ token: string; user: AuthUser }>('/auth/login', {
        method: 'POST',
        body: JSON.stringify({ email, password }),
      });
      setUser(res.user);
      if (!res.user.trocarSenha) await refreshAll();
    },
    [refreshAll]
  );

  const atualizarPerfil = useCallback(async (name: string) => {
    const res = await apiRequest<{ user: AuthUser }>('/auth/me', {
      method: 'PATCH',
      body: JSON.stringify({ name }),
    });
    setUser((prev) => (prev ? { ...prev, name: res.user.name } : res.user));
  }, []);

  const logout = useCallback(() => {
    void revokeSession();
    setUser(null);
    setPausas([]);
    setSenders(null);
    setTemplates([]);
    setRegras([]);
    setCanal(null);
  }, []);

  const usarCanalDemo = useCallback(async () => {
    const res = await apiRequest<{ canal: CanalConnection }>('/whatsapp/mock', {
      method: 'POST',
      body: JSON.stringify({}),
    });
    setCanal(res.canal);
    void refreshSenders().catch(() => {});
  }, [refreshSenders]);

  const listChatwootInboxes = useCallback(
    async (payload?: { url?: string; accountId?: string; token?: string }) => {
      const res = await apiRequest<{ inboxes: ChatwootInboxItem[] }>('/whatsapp/chatwoot/inboxes', {
        method: 'POST',
        body: JSON.stringify(payload ?? {}),
      });
      return res.inboxes;
    },
    []
  );

  const connectRealChatwoot = useCallback(
    async (payload: {
      url: string;
      accountId: string;
      inboxId: string;
      token?: string;
      cadenciaPadrao: CadenceType;
    }) => {
      const res = await apiRequest<{ canal: CanalConnection | null; disponivel: boolean }>(
        '/whatsapp/chatwoot/test',
        { method: 'POST', body: JSON.stringify(payload) }
      );
      setCanal(res.canal);
      await pollWhatsappStatus().catch(() => {});
      return { disponivel: res.disponivel };
    },
    [pollWhatsappStatus]
  );

  const desligarCanal = useCallback(async () => {
    await apiRequest('/whatsapp/canal', { method: 'DELETE' });
    setCanal(null);
    void refreshSenders().catch(() => {});
  }, [refreshSenders]);

  const createTemplate = useCallback(
    async (payload: {
      titulo: string;
      categoria: TemplateCategory;
      canal: CanalType;
      corpo: string;
      variaveis: string[];
    }) => {
      const res = await apiRequest<{ template: TemplateItem }>('/templates', {
        method: 'POST',
        body: JSON.stringify(payload),
      });
      setTemplates((prev) => [res.template, ...prev]);
      return res.template;
    },
    []
  );

  const updateTemplate = useCallback(
    async (
      nome: string,
      patch: {
        titulo?: string;
        categoria?: TemplateCategory;
        status?: 'PRONTO' | 'APPROVED' | 'PAUSED';
        corpo?: string;
        variaveis?: string[];
      }
    ) => {
      const res = await apiRequest<{ template: TemplateItem }>(
        `/templates/${encodeURIComponent(nome)}`,
        {
          method: 'PATCH',
          body: JSON.stringify(patch),
        }
      );
      setTemplates((prev) => prev.map((t) => (t.nome === nome ? res.template : t)));
      return res.template;
    },
    []
  );

  const deleteTemplate = useCallback(async (nome: string) => {
    await apiRequest(`/templates/${encodeURIComponent(nome)}`, {
      method: 'DELETE',
    });
    setTemplates((prev) => prev.filter((t) => t.nome !== nome));
  }, []);

  const atualizarRegra = useCallback(
    async (
      id: AutomationId,
      patch: Partial<Pick<AutomationRule, 'ativa' | 'dias' | 'horario' | 'templateNome'>>
    ) => {
      setRegras((prev) => prev.map((r) => (r.id === id ? { ...r, ...patch } : r)));
      const res = await apiRequest<{ regra: AutomationRule }>(`/automations/${id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      setRegras((prev) => prev.map((r) => (r.id === id ? res.regra : r)));
    },
    []
  );

  const criarCampanhas = useCallback(async (payloads: Array<Record<string, any>>) => {
    const res = await apiRequest<{ campanhas: CampaignSummary[] }>('/campaigns', {
      method: 'POST',
      body: JSON.stringify({ campaigns: payloads }),
    });
    return res.campanhas;
  }, []);

  const iniciarAgendadaAgora = useCallback(async (id: string, tipo?: 'boas_vindas' | 'volte_sempre') => {
    const res = await apiRequest<{ campanha: CampaignSummary }>(`/campaigns/${id}/start-now`, {
      method: 'POST',
      body: JSON.stringify(tipo ? { tipo } : {}),
    });
    return res.campanha;
  }, []);

  const reenviarFalhas = useCallback(async (id: string) => {
    const res = await apiRequest<{ requeued: number }>(`/campaigns/${id}/retry-failed`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
    return res.requeued;
  }, []);

  const trocarSenha = useCallback(
    async (senhaAtual: string, novaSenha: string) => {
      await apiRequest<{ token: string }>('/auth/password', {
        method: 'POST',
        body: JSON.stringify({ senhaAtual, novaSenha }),
      });
      // Primeiro acesso concluído: libera o painel e carrega os dados.
      if (user?.trocarSenha) {
        setUser({ ...user, trocarSenha: false });
        await refreshAll();
      }
    },
    [user, refreshAll]
  );

  const restaurarDemo = useCallback(async () => {
    await apiRequest('/demo/reset', { method: 'POST', body: JSON.stringify({}) });
    await refreshAll();
  }, [refreshAll]);

  const contextValue = useMemo<AppContextValue>(
    () => ({
      user,
      loadingAuth,
      loadingData,
      canal,
      chatwootFormConfig,
      templates,
      regras,
      pausas,
      senders,
      refreshSenders,
      appConfig,
      isAdmin: user?.role === 'admin',
      atualizarPerfil,
      trocarSenha,
      login,
      logout,
      refreshAll,
      pollWhatsappStatus,
      usarCanalDemo,
      listChatwootInboxes,
      connectRealChatwoot,
      desligarCanal,
      createTemplate,
      updateTemplate,
      deleteTemplate,
      atualizarRegra,
      criarCampanhas,
      iniciarAgendadaAgora,
      reenviarFalhas,
      restaurarDemo,
    }),
    [
      user,
      loadingAuth,
      loadingData,
      canal,
      chatwootFormConfig,
      templates,
      regras,
      pausas,
      senders,
      refreshSenders,
      appConfig,
      atualizarPerfil,
      trocarSenha,
      login,
      logout,
      refreshAll,
      pollWhatsappStatus,
      usarCanalDemo,
      listChatwootInboxes,
      connectRealChatwoot,
      desligarCanal,
      createTemplate,
      updateTemplate,
      deleteTemplate,
      atualizarRegra,
      criarCampanhas,
      iniciarAgendadaAgora,
      reenviarFalhas,
      restaurarDemo,
    ]
  );

  return <AppContext.Provider value={contextValue}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error('useApp deve ser usado dentro de AppProvider');
  }
  return ctx;
}
