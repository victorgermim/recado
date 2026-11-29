import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@': path.resolve(rootDir, 'apps/web/src'),
      '@recado/shared': path.resolve(rootDir, 'packages/shared/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/src/**/*.test.ts', 'apps/*/src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 15000,
    fileParallelism: false,
    env: {
      // Banco de testes: sobrescreva com TEST_DATABASE_URL (ex.: Postgres em outra porta).
      DATABASE_URL: process.env.TEST_DATABASE_URL || 'postgresql://recado:recado@localhost:5432/recado_test',
      SEND_WINDOW: 'off',
      CHATWOOT_API_TOKEN: '',
      CHATWOOT_WEBHOOK_SECRET: '',
      QR_POLL_DELAY_MS: '5',
    },
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html', 'json-summary'],
      thresholds: {
        lines: 100,
        statements: 100,
        functions: 100,
        branches: 100,
      },
      include: [
        'packages/shared/src/**/*.ts',
        'apps/api/src/**/*.ts',
        'apps/web/src/lib/**/*.ts',
        'apps/web/src/lib/**/*.tsx',
      ],
      exclude: [
        '**/__tests__/**',
        '**/*.test.ts',
        'apps/api/src/server.ts',
        'apps/api/src/config/prisma.ts',
      ],
    },
  },
});
