import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean(process.env.CI);
// Portas padrão 3333 (API) e 3000 (painel). Mude com E2E_API_PORT/E2E_WEB_PORT se já houver algo nelas.
const apiPort = process.env.E2E_API_PORT || '3333';
const webPort = process.env.E2E_WEB_PORT || '3000';

export default defineConfig({
  testDir: './e2e',
  fullyParallel: false,
  workers: 1,
  // Na CI: falha se sobrar test.only e tenta 1 vez de novo (o relatório marca como "flaky").
  forbidOnly: isCI,
  retries: isCI ? 1 : 0,
  timeout: 30_000,
  expect: {
    timeout: 10_000,
  },
  reporter: [['list'], ['html', { open: 'never' }]],
  use: {
    baseURL: `http://localhost:${webPort}`,
    // Como nas máquinas da equipe (a CI roda em UTC/inglês).
    locale: 'pt-BR',
    timezoneId: 'America/Sao_Paulo',
    trace: 'on-first-retry',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'chromium',
      use: { ...devices['Desktop Chrome'] },
    },
  ],
  webServer: [
    {
      command: 'npm run dev:api',
      url: `http://localhost:${apiPort}/api/health`,
      // Senha provisória de quem é criado pelo banco (e2e/helpers/db.ts, SENHA_PROVISORIA_E2E).
      env: { ADMIN_INITIAL_PASSWORD: 'provisoria-e2e-123', PORT: apiPort, CORS_ORIGIN: `http://localhost:${webPort}` },
      reuseExistingServer: true,
      // Primeiro compile do Next/tsx numa máquina limpa da CI é mais lento.
      timeout: isCI ? 180_000 : 60_000,
    },
    {
      command: `npx next dev -p ${webPort}`,
      cwd: 'apps/web',
      url: `http://localhost:${webPort}/login`,
      env: { NEXT_PUBLIC_API_URL: `http://localhost:${apiPort}/api` },
      reuseExistingServer: true,
      // Primeiro compile do Next/tsx numa máquina limpa da CI é mais lento.
      timeout: isCI ? 180_000 : 60_000,
    },
  ],
});
