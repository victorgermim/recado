import { FastifyInstance, FastifyReply } from 'fastify';
import { requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { commitImport, ImportError, importSchema, planImport, serializePreview } from '../services/import.service.js';
import { cancelOptedOutMessages, notifyDispatch } from '../workers/dispatch.worker.js';
import { invalidateCampaignsSummaryCache, loadCampaignSummary } from './campaigns.routes.js';

/** Uma lista de ~5 mil clientes passa de 1 MB, o limite padrão do Fastify. */
const IMPORT_BODY_LIMIT = 20 * 1024 * 1024;
const importLimiter = createRateLimiter({ scope: 'imports', max: 30, windowMs: 60_000 });

function sendImportError(err: unknown, reply: FastifyReply) {
  if (err instanceof ImportError) {
    return reply.status(err.statusCode).send({ error: err.message });
  }
  throw err;
}

export async function importsRoutes(app: FastifyInstance) {
  /** Prévia: quantos envios, quando, e o que é duplicata, repetido, atrasado ou sem dados. Não grava nada. */
  app.post(
    '/api/imports/preview',
    { preHandler: [requireAuth, importLimiter], bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply) => {
      const parsed = importSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Lista inválida.' });
      try {
        return serializePreview(await planImport(parsed.data));
      } catch (err) {
        return sendImportError(err, reply);
      }
    }
  );

  /** Grava clientes, reservas e a fila de envio (um envio por lista, ou só atualização cadastral). */
  app.post(
    '/api/imports',
    { preHandler: [requireAuth, importLimiter], bodyLimit: IMPORT_BODY_LIMIT },
    async (request, reply) => {
      const parsed = importSchema.safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Lista inválida.' });
      let result: Awaited<ReturnType<typeof commitImport>>;
      try {
        result = await commitImport(parsed.data);
      } catch (err) {
        return sendImportError(err, reply);
      }
      const atualizados = { clientes: result.clientes, reservasNovas: result.reservasNovas };
      if (!result.campaignId) {
        return reply.status(200).send({ campanha: null, atualizados });
      }
      // Rede de segurança: alguém pode ter pedido para sair entre a prévia e a gravação.
      await cancelOptedOutMessages();
      invalidateCampaignsSummaryCache();
      notifyDispatch();
      return reply.status(201).send({ campanha: await loadCampaignSummary(result.campaignId), atualizados });
    }
  );
}
