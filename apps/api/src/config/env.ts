import 'dotenv/config';

const DEV_JWT_SECRET = 'recado-dev-secret-nao-usar-em-producao';

export type AppRole = 'all' | 'api' | 'worker';

export function parseRole(raw: string | undefined): AppRole {
  return raw === 'api' || raw === 'worker' ? raw : 'all';
}

export function parseBool(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === '') return fallback;
  return ['1', 'true', 'yes', 'sim'].includes(raw.trim().toLowerCase());
}

/**
 * Em quantos proxies confiar para achar o IP real (X-Forwarded-For). Nunca "todos": o cliente
 * escreveria o próprio IP no cabeçalho e driblaria o limite de login. Padrão em produção: 1 (um
 * proxy reverso na frente, ex.: Traefik ou Nginx). Também aceita uma lista de IPs/CIDRs confiáveis ("10.0.0.0/8,172.16.0.0/12").
 */
export function parseTrustProxy(raw: string | undefined, isProduction: boolean): false | number | string {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return isProduction ? 1 : false;
  if (['0', 'false', 'no', 'nao', 'não', 'off'].includes(value)) return false;
  if (['true', 'yes', 'sim'].includes(value)) return 1;
  if (/^\d+$/.test(value)) return Number(value);
  return raw!.trim();
}

/** "08:00-20:00" -> { inicio: '08:00', fim: '20:00' }. Vazio, "off" ou "24h" desliga a janela. */
export function parseSendWindow(raw: string | undefined): { inicio: string; fim: string } | null {
  const value = (raw ?? '08:00-20:00').trim().toLowerCase();
  if (!value || value === 'off' || value === '24h') return null;
  const match = value.match(/^(\d{2}:\d{2})\s*-\s*(\d{2}:\d{2})$/);
  if (!match) return { inicio: '08:00', fim: '20:00' };
  return { inicio: match[1], fim: match[2] };
}

/**
 * "https://a.com/x, https://b.com" -> ['https://a.com', 'https://b.com']. Só guarda a origem
 * (protocolo + host + porta) de endereços http(s) válidos; o resto é ignorado.
 */
export function parseOriginList(raw: string | undefined): string[] {
  const out: string[] = [];
  for (const item of (raw ?? '').split(',')) {
    const value = item.trim();
    if (!value) continue;
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'https:' || parsed.protocol === 'http:') out.push(parsed.origin);
    } catch {
      // valor inválido: ignorado
    }
  }
  return out;
}

/**
 * Garante limite explícito de conexões do Prisma por papel do processo (api=15, worker=5),
 * ficando sempre com folga abaixo do max_connections=40 do PostgreSQL (docker-compose.yml).
 */
export function withConnectionPoolDefaults(rawUrl: string, role: AppRole): string {
  try {
    const parsed = new URL(rawUrl);
    if ((parsed.protocol === 'postgresql:' || parsed.protocol === 'postgres:') && parsed.pathname.length > 1) {
      if (!parsed.searchParams.has('connection_limit')) {
        parsed.searchParams.set('connection_limit', role === 'worker' ? '5' : '15');
      }
      if (!parsed.searchParams.has('pool_timeout')) {
        parsed.searchParams.set('pool_timeout', '15');
      }
      return parsed.toString();
    }
  } catch {
    // URL inválida ou customizada: devolve sem mexer
  }
  return rawUrl;
}

export function loadEnv(source: NodeJS.ProcessEnv = process.env) {
  const isProduction = source.NODE_ENV === 'production';
  const appRole = parseRole(source.APP_ROLE);
  const rawDbUrl =
    source.DATABASE_URL || 'postgresql://recado:recado@localhost:5432/recado';
  return {
    isProduction,
    appRole,
    port: Number(source.PORT || 3333),
    jwtSecret: source.JWT_SECRET || DEV_JWT_SECRET,
    /** Chave dedicada opcional para criptografar tokens em repouso (fallback: HKDF sobre JWT_SECRET). */
    credentialsSecret: source.CREDENTIALS_SECRET || '',
    corsOrigins: (source.CORS_ORIGIN || 'http://localhost:3000')
      .split(',')
      .map((o) => o.trim())
      .filter(Boolean),
    databaseUrl: withConnectionPoolDefaults(rawDbUrl, appRole),

    /**
     * Modo demonstração: no banco vazio, cria o usuário de demo, o canal mock e dados fictícios.
     * Padrão: ligado fora de produção. Em produção só liga com DEMO_MODE=true explícito.
     */
    demoMode: parseBool(source.DEMO_MODE, !isProduction),
    /** Nome da marca nos alertas e no webhook cadastrado no Chatwoot (white label). */
    brandName: (source.BRAND_NAME || 'Recado').trim(),
    adminEmail: (source.ADMIN_EMAIL || 'demo@exemplo.com').trim().toLowerCase(),
    adminInitialPassword: source.ADMIN_INITIAL_PASSWORD || '',

    /** Intervalo do laço do worker. A cadência real é controlada por canal (proximo_envio_em). */
    dispatchTickMs: Number(source.DISPATCH_TICK_MS || 1500),
    /** De quanto em quanto tempo o worker confere entregas, leituras e respostas no provedor. */
    statusSyncEveryMs: Number(source.STATUS_SYNC_EVERY_MS || 45_000),
    sendWindow: parseSendWindow(source.SEND_WINDOW),
    sendTimezone: source.SEND_TIMEZONE || 'America/Sao_Paulo',

    chatwootUrl: (source.CHATWOOT_URL || '').trim(),
    /**
     * Outros servidores Chatwoot aceitos nas Configurações Avançadas, além do CHATWOOT_URL.
     * Em produção, qualquer origem fora dessa lista é recusada (proteção contra SSRF).
     */
    chatwootAllowedOrigins: parseOriginList(source.CHATWOOT_ALLOWED_ORIGINS),
    /**
     * Endereço público desta API (ex.: https://api.exemplo.com/api), usado para montar no
     * servidor a URL do webhook cadastrada no Chatwoot. Vazio: deduz do host da requisição.
     */
    publicApiUrl: (source.PUBLIC_API_URL || '').trim().replace(/\/+$/, ''),
    chatwootAccountId: source.CHATWOOT_ACCOUNT_ID || '1',
    chatwootInboxId: source.CHATWOOT_INBOX_ID || '',
    chatwootApiToken: source.CHATWOOT_API_TOKEN || '',
    chatwootWebhookSecret: source.CHATWOOT_WEBHOOK_SECRET || '',
    chatwootTimeoutMs: Number(source.CHATWOOT_TIMEOUT_MS || 15000),
    trustProxy: parseTrustProxy(source.TRUST_PROXY, isProduction),
    /** Cache curto em memória para absorver rajadas de polling em produção. */
    healthCacheMs: Number(source.HEALTH_CACHE_MS ?? (isProduction ? 2000 : 0)),
    summaryCacheMs: Number(source.SUMMARY_CACHE_MS ?? (isProduction ? 3000 : 0)),

    /** Alertas operacionais (canal caiu, canal pausado, envio incerto). Qualquer um dos dois, ou ambos. */
    alertWebhookUrl: source.ALERT_WEBHOOK_URL || '',
    telegramBotToken: source.TELEGRAM_BOT_TOKEN || '',
    telegramChatId: source.TELEGRAM_CHAT_ID || '',
    /** Mesmo alerta (evento + canal) não se repete dentro desta janela. */
    alertDedupMs: Number(source.ALERT_DEDUP_MS || 30 * 60_000),
  };
}

export const env = loadEnv(process.env);

/**
 * Em produção, recusa subir com segredos padrão ou ausentes.
 * Chamado só no boot (server.ts), para não atrapalhar testes que importam `env`.
 */
export function assertProductionEnv(source: NodeJS.ProcessEnv = process.env): string[] {
  if (source.NODE_ENV !== 'production') return [];
  const problems: string[] = [];

  const jwt = source.JWT_SECRET || '';
  if (!jwt || jwt === DEV_JWT_SECRET || jwt.length < 32) {
    problems.push('JWT_SECRET precisa ter pelo menos 32 caracteres aleatórios.');
  }
  if (!source.DATABASE_URL) {
    problems.push('DATABASE_URL não definido.');
  }
  const role = parseRole(source.APP_ROLE);
  if (role !== 'worker') {
    if (!source.CORS_ORIGIN) {
      problems.push('CORS_ORIGIN precisa listar o domínio do painel (ex.: https://painel.exemplo.com).');
    }
    if (!source.CHATWOOT_WEBHOOK_SECRET || source.CHATWOOT_WEBHOOK_SECRET.length < 16) {
      problems.push('CHATWOOT_WEBHOOK_SECRET precisa ter pelo menos 16 caracteres.');
    }
  }
  return problems;
}
