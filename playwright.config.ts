import { defineConfig, devices } from '@playwright/test';

const isCI = Boolean(process.env.CI);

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
    baseURL: 'http://localhost:3000',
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
      url: 'http://localhost:3333/api/health',
      // Senha provisória de quem é criado pelo banco (e2e/helpers/db.ts, SENHA_PROVISORIA_E2E).
      env: { ADMIN_INITIAL_PASSWORD: 'provisoria-e2e-123' },
      reuseExistingServer: true,
      // Primeiro compile do Next/tsx numa máquina limpa da CI é mais lento.
      timeout: isCI ? 180_000 : 60_000,
    },
    {
      command: 'npm run dev:web',
      url: 'http://localhost:3000/login',
      reuseExistingServer: true,
      // Primeiro compile do Next/tsx numa máquina limpa da CI é mais lento.
      timeout: isCI ? 180_000 : 60_000,
    },
  ],
});
