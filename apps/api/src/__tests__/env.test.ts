import { afterEach, describe, expect, it } from 'vitest';
import {
  assertProductionEnv,
  env,
  loadEnv,
  parseBool,
  parseOriginList,
  parseRole,
  parseSendWindow,
  withConnectionPoolDefaults,
} from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';

describe('config/env', () => {
  it('interpreta a janela de envio, booleanos, papéis, pool de conexões e valores padrão de loadEnv', () => {
    expect(parseSendWindow(undefined)).toEqual({ inicio: '08:00', fim: '20:00' });
    expect(parseSendWindow('07:30 - 21:00')).toEqual({ inicio: '07:30', fim: '21:00' });
    expect(parseSendWindow('off')).toBeNull();
    expect(parseSendWindow('24h')).toBeNull();
    expect(parseSendWindow('')).toBeNull();
    expect(parseSendWindow('lixo')).toEqual({ inicio: '08:00', fim: '20:00' });

    expect(parseBool(undefined, true)).toBe(true);
    expect(parseBool('', false)).toBe(false);
    expect(parseBool('sim', false)).toBe(true);
    expect(parseBool('false', true)).toBe(false);

    expect(parseRole('api')).toBe('api');
    expect(parseRole('worker')).toBe('worker');
    expect(parseRole('outro')).toBe('all');

    expect(withConnectionPoolDefaults('postgresql://u:p@localhost:5432/db', 'api')).toBe(
      'postgresql://u:p@localhost:5432/db?connection_limit=15&pool_timeout=15'
    );
    expect(withConnectionPoolDefaults('postgres://u:p@localhost:5432/db?connection_limit=9&pool_timeout=5', 'worker')).toBe(
      'postgres://u:p@localhost:5432/db?connection_limit=9&pool_timeout=5'
    );
    expect(withConnectionPoolDefaults('postgresql://u:p@localhost:5432/db', 'worker')).toContain('connection_limit=5');
    expect(withConnectionPoolDefaults('postgresql://u:p@localhost:5432', 'api')).toBe('postgresql://u:p@localhost:5432');
    expect(withConnectionPoolDefaults('mysql://u:p@localhost:3306/db', 'api')).toBe('mysql://u:p@localhost:3306/db');
    expect(withConnectionPoolDefaults('nao-e-url', 'api')).toBe('nao-e-url');

    const defaults = loadEnv({});
    expect(defaults.databaseUrl).toContain('recado');
    expect(defaults.databaseUrl).toContain('connection_limit=15');
    expect(defaults.demoMode).toBe(true);
    expect(defaults.port).toBe(3333);
    expect(defaults.healthCacheMs).toBe(0);
    expect(defaults.summaryCacheMs).toBe(0);
    expect(defaults.credentialsSecret).toBe('');

    const prodDefaults = loadEnv({ NODE_ENV: 'production' });
    expect(prodDefaults.healthCacheMs).toBe(2000);
    expect(prodDefaults.summaryCacheMs).toBe(3000);

    const custom = loadEnv({
      NODE_ENV: 'production',
      PORT: '4000',
      JWT_SECRET: 'segredo',
      CREDENTIALS_SECRET: 'segredo-credenciais',
      CORS_ORIGIN: 'https://a.com, https://b.com',
      DATABASE_URL: 'postgresql://db',
      DEMO_MODE: '1',
      ADMIN_EMAIL: 'ADMIN@EXEMPLO.COM',
      ADMIN_INITIAL_PASSWORD: 'init',
      DISPATCH_TICK_MS: '2000',
      STATUS_SYNC_EVERY_MS: '9000',
      BRAND_NAME: ' Academia Modelo ',
      SEND_WINDOW: 'off',
      SEND_TIMEZONE: 'UTC',
      CHATWOOT_URL: 'https://cw.local',
      CHATWOOT_ALLOWED_ORIGINS: 'https://cw2.exemplo/app, lixo',
      PUBLIC_API_URL: ' https://api.exemplo/api/// ',
      CHATWOOT_ACCOUNT_ID: '2',
      CHATWOOT_INBOX_ID: '9',
      CHATWOOT_API_TOKEN: 'tok',
      CHATWOOT_WEBHOOK_SECRET: 'whsec',
      CHATWOOT_TIMEOUT_MS: '5000',
      TRUST_PROXY: 'no',
      HEALTH_CACHE_MS: '500',
      SUMMARY_CACHE_MS: '750',
      ALERT_WEBHOOK_URL: 'https://n8n',
      TELEGRAM_BOT_TOKEN: 'tg',
      TELEGRAM_CHAT_ID: '123',
      ALERT_DEDUP_MS: '1000',
    });
    expect(custom.isProduction).toBe(true);
    expect(custom.port).toBe(4000);
    expect(custom.credentialsSecret).toBe('segredo-credenciais');
    expect(custom.corsOrigins).toEqual(['https://a.com', 'https://b.com']);
    expect(custom.demoMode).toBe(true);
    expect(custom.statusSyncEveryMs).toBe(9000);
    expect(custom.brandName).toBe('Academia Modelo');
    expect(defaults.brandName).toBe('Recado');
    expect(defaults.statusSyncEveryMs).toBe(45_000);
    expect(defaults.chatwootUrl).toBe('');
    expect(custom.trustProxy).toBe(false);
    expect(custom.healthCacheMs).toBe(500);
    expect(custom.summaryCacheMs).toBe(750);
    expect(custom.chatwootAllowedOrigins).toEqual(['https://cw2.exemplo']);
    expect(custom.publicApiUrl).toBe('https://api.exemplo/api');
    expect(loadEnv({}).chatwootAllowedOrigins).toEqual([]);
    expect(loadEnv({}).publicApiUrl).toBe('');
  });

  it('parseOriginList guarda só a origem de endereços http(s) válidos', () => {
    expect(parseOriginList(undefined)).toEqual([]);
    expect(parseOriginList(' , ')).toEqual([]);
    expect(parseOriginList('https://a.com/x?y=1, http://b.com:8080/, ftp://c.com, nao-e-url')).toEqual([
      'https://a.com',
      'http://b.com:8080',
    ]);
  });

  it('fora de produção não exige nada', () => {
    expect(assertProductionEnv({ NODE_ENV: 'development' })).toEqual([]);
  });

  it('em produção recusa segredos ausentes ou fracos', () => {
    const problems = assertProductionEnv({ NODE_ENV: 'production' });
    expect(problems.join(' ')).toContain('JWT_SECRET');
    expect(problems.join(' ')).toContain('DATABASE_URL');
    expect(problems.join(' ')).toContain('CORS_ORIGIN');
    expect(problems.join(' ')).toContain('CHATWOOT_WEBHOOK_SECRET');

    const ok = assertProductionEnv({
      NODE_ENV: 'production',
      JWT_SECRET: 'a'.repeat(64),
      DATABASE_URL: 'postgresql://x',
      CORS_ORIGIN: 'https://painel.exemplo.com',
      CHATWOOT_WEBHOOK_SECRET: 'b'.repeat(32),
    });
    expect(ok).toEqual([]);

    // O worker não recebe HTTP público: não precisa de CORS nem segredo de webhook.
    expect(
      assertProductionEnv({
        NODE_ENV: 'production',
        APP_ROLE: 'worker',
        JWT_SECRET: 'a'.repeat(64),
        DATABASE_URL: 'postgresql://x',
      })
    ).toEqual([]);
  });
});

describe('bootstrap do admin', () => {
  const prev = { isProduction: env.isProduction, pwd: env.adminInitialPassword, email: env.adminEmail, demo: env.demoMode };

  afterEach(async () => {
    env.isProduction = prev.isProduction;
    env.adminInitialPassword = prev.pwd;
    env.adminEmail = prev.email;
    env.demoMode = prev.demo;
    await prisma.user.deleteMany({ where: { email: 'admin-teste@exemplo.com' } });
  });

  it('em produção sem admin cadastrado exige ADMIN_INITIAL_PASSWORD forte', async () => {
    expect(env.databaseUrl).toContain('recado_test');
    const admins = await prisma.user.findMany({ where: { role: 'admin' } });
    await prisma.user.updateMany({ where: { role: 'admin' }, data: { role: 'operator-temp' } });
    try {
      env.isProduction = true;
      env.demoMode = false;
      env.adminEmail = 'admin-teste@exemplo.com';

      env.adminInitialPassword = '';
      await expect(ensureBaseUserAndConfigs()).rejects.toThrow('ADMIN_INITIAL_PASSWORD');

      env.adminInitialPassword = 'curta';
      await expect(ensureBaseUserAndConfigs()).rejects.toThrow('12 caracteres');

      env.adminInitialPassword = 'uma-senha-bem-comprida';
      await ensureBaseUserAndConfigs();
      const created = await prisma.user.findUnique({ where: { email: 'admin-teste@exemplo.com' } });
      expect(created?.role).toBe('admin');
      // Em produção o 1º admin nasce com a senha provisória: define a própria no primeiro acesso.
      expect(created?.passwordHash).toBe('');

      await prisma.user.deleteMany({ where: { email: 'admin-teste@exemplo.com' } });
      env.isProduction = false;
      env.adminInitialPassword = '';
      await ensureBaseUserAndConfigs();
      const devAdmin = await prisma.user.findUnique({ where: { email: 'admin-teste@exemplo.com' } });
      expect(devAdmin?.role).toBe('admin');
    } finally {
      await prisma.user.updateMany({
        where: { id: { in: admins.map((a) => a.id) } },
        data: { role: 'admin' },
      });
    }
  });
});
