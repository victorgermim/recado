import Fastify from 'fastify';
import { buildApp, getWorkerHealth } from './app.js';
import { assertProductionEnv, env } from './config/env.js';
import { prisma } from './config/prisma.js';
import { encryptLegacyConnectionSecrets } from './services/credentials.service.js';
import { ensureBaseUserAndConfigs, resetDemoCampaigns } from './services/demo.service.js';
import {
  getDispatchEngineStatus,
  startDispatchEngine,
  stopDispatchEngine,
} from './workers/dispatch.worker.js';

/**
 * APP_ROLE:
 *  - all    (padrão) API HTTP + worker no mesmo processo. Dev, testes E2E e deploy enxuto.
 *  - api    só a API HTTP (painel, uploads, webhooks).
 *  - worker só o worker de envio, com um /api/health mínimo para o healthcheck do container.
 */
async function bootstrap() {
  const problems = assertProductionEnv();
  if (problems.length > 0) {
    console.error('Configuração de produção inválida:\n - ' + problems.join('\n - '));
    process.exit(1);
  }
  // `node dist/server.js --check-env`: o entrypoint valida a configuração antes de mexer no banco.
  if (process.argv.includes('--check-env')) {
    process.exit(0);
  }

  await prisma.$connect();

  const runsApi = env.appRole !== 'worker';
  const runsWorker = env.appRole !== 'api';

  if (runsApi) {
    await ensureBaseUserAndConfigs();
    const migradas = await encryptLegacyConnectionSecrets();
    if (migradas > 0) console.log(`[Credenciais] ${migradas} token(s) antigo(s) criptografado(s) em repouso.`);
    if (env.demoMode) {
      if (env.isProduction) {
        console.warn('[Demo] DEMO_MODE ligado com NODE_ENV=production: só para demonstração, nunca com dados reais.');
      }
      if ((await prisma.campaign.count()) === 0) await resetDemoCampaigns();
    }
  }

  const app = runsApi ? await buildApp({ logger: true }) : Fastify({ logger: false });

  if (!runsApi) {
    app.get('/api/health', async (_request, reply) => {
      const engine = getDispatchEngineStatus();
      const body = { status: engine.saudavel ? 'ok' : 'degradado', role: env.appRole, worker: await getWorkerHealth() };
      return reply.status(engine.saudavel || engine.ultimoCicloEm === null ? 200 : 503).send(body);
    });
  }

  if (runsWorker) {
    startDispatchEngine();
  }

  await app.listen({ port: env.port, host: '0.0.0.0' });
  console.log(`${env.brandName} [${env.appRole}] ouvindo na porta ${env.port}`);

  const shutdown = async (signal: string) => {
    console.log(`Recebido ${signal}, encerrando com segurança...`);
    await stopDispatchEngine();
    await app.close();
    await prisma.$disconnect();
    process.exit(0);
  };
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

bootstrap().catch((err) => {
  console.error('Falha ao iniciar a API:', err);
  process.exit(1);
});
