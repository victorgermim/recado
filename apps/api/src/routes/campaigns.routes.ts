import { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildDuplicateKey, ERROS_SEM_REENVIO, MESSAGE_STATUSES, MessageStatus } from '@recado/shared';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { requireAdmin, requireAuth } from '../middleware/auth.middleware.js';
import { createRateLimiter } from '../middleware/rate-limit.js';
import { recordAuditLog } from '../services/audit.service.js';
import { cancelOptedOutMessages, notifyDispatch, syncDispatchedMessages } from '../workers/dispatch.worker.js';
import { resetDemoCampaigns } from '../services/demo.service.js';

/** Uma lista de ~5 mil clientes passa de 1 MB, o limite padrão do Fastify. */
const CREATE_BODY_LIMIT = 20 * 1024 * 1024;
const syncLimiter = createRateLimiter({ scope: 'campaign-sync', max: 15, windowMs: 60_000 });

const messageInputSchema = z.object({
  nome: z.string().min(1),
  telefone: z.string().min(8),
  variaveis: z.array(z.string()).default([]),
  checkin: z.string().optional().nullable(),
  checkout: z.string().optional().nullable(),
  agendadaPara: z.number().optional().nullable(),
});

const campaignInputSchema = z.object({
  nome: z.string().min(1),
  canal: z.enum(['chatwoot', 'meta']).default('chatwoot'),
  template: z.string().min(1),
  corpoCustomizado: z.string().optional().nullable(),
  tipoAutomacao: z.enum(['boas_vindas', 'volte_sempre']).optional().nullable(),
  cadencia: z.enum(['rapida', 'segura', 'conservadora']).default('segura'),
  origem: z.string().optional().nullable(),
  agendadaPara: z.number().optional().nullable(),
  mensagens: z.array(messageInputSchema).min(1),
});

const createCampaignsBodySchema = z.union([
  campaignInputSchema,
  z.object({ campaigns: z.array(campaignInputSchema).min(1) }),
]);

const listQuerySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const detailQuerySchema = z.object({
  status: z.enum(['todos', ...MESSAGE_STATUSES] as [string, ...string[]]).default('todos'),
  q: z.string().trim().max(80).default(''),
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

const startNowBodySchema = z.object({
  tipo: z.enum(['boas_vindas', 'volte_sempre']).optional(),
});

export type CampaignStats = Record<MessageStatus, number> & { total: number };

export function emptyStats(): CampaignStats {
  const stats = { total: 0 } as CampaignStats;
  for (const st of MESSAGE_STATUSES) stats[st] = 0;
  return stats;
}

export function addCount(stats: CampaignStats, status: string, count: number) {
  if ((MESSAGE_STATUSES as string[]).includes(status)) {
    stats[status as MessageStatus] += count;
  }
  stats.total += count;
}

async function statsByCampaign(ids: string[]): Promise<Map<string, CampaignStats>> {
  const map = new Map<string, CampaignStats>(ids.map((id) => [id, emptyStats()]));
  if (ids.length === 0) return map;
  const grouped = await prisma.campaignMessage.groupBy({
    by: ['campaignId', 'status'],
    where: { campaignId: { in: ids } },
    _count: { _all: true },
  });
  for (const row of grouped) {
    addCount(map.get(row.campaignId)!, row.status, row._count._all);
  }
  return map;
}

interface GlobalSummary {
  agendadas: { envios: number; mensagens: number };
  ativos: CampaignStats;
}

/**
 * Os KPIs do topo de /envios olham só a janela operacional (envios criados nos últimos 30 dias,
 * mais os agendados): o histórico encerrado há meses não é recontado a cada poll.
 */
export const SUMMARY_WINDOW_DAYS = 30;

let summaryInFlight: Promise<GlobalSummary> | null = null;
let summaryCache: { expiresAt: number; value: GlobalSummary } | null = null;

export function invalidateCampaignsSummaryCache() {
  summaryCache = null;
}

export async function getGlobalSummary(now: Date): Promise<GlobalSummary> {
  if (summaryCache && now.getTime() < summaryCache.expiresAt) {
    return summaryCache.value;
  }
  if (!summaryInFlight) {
    const windowStart = new Date(now.getTime() - SUMMARY_WINDOW_DAYS * 86_400_000);
    summaryInFlight = (async () => {
      const [agendadasDisparos, resumoRows] = await Promise.all([
        prisma.campaign.count({ where: { agendadaPara: { gt: now } } }),
        prisma.$queryRaw<Array<{ agendada: boolean; status: string; qtd: number }>>`
          SELECT (c.agendada_para IS NOT NULL AND c.agendada_para > ${now}) AS agendada,
                 m.status,
                 COUNT(*)::int AS qtd
          FROM campaigns c
          JOIN campaign_messages m ON m.campaign_id = c.id
          WHERE c.criada_em >= ${windowStart} OR c.agendada_para > ${now}
          GROUP BY 1, 2`,
      ]);
      let agendadasMensagens = 0;
      const ativos = emptyStats();
      for (const row of resumoRows) {
        if (row.agendada) agendadasMensagens += row.qtd;
        else addCount(ativos, row.status, row.qtd);
      }
      const value: GlobalSummary = {
        agendadas: { envios: agendadasDisparos, mensagens: agendadasMensagens },
        ativos,
      };
      if (env.summaryCacheMs > 0) {
        summaryCache = { expiresAt: Date.now() + env.summaryCacheMs, value };
      }
      return value;
    })().finally(() => {
      summaryInFlight = null;
    });
  }
  return summaryInFlight;
}

/**
 * Remove linhas repetidas da planilha (mesmo telefone, mesmas variáveis e mesmo horário).
 * Pessoas diferentes com o mesmo telefone (família na mesma reserva) continuam, porque o
 * nome/variáveis mudam.
 */
export function dedupeMessages<T extends { telefone: string; variaveis: string[]; agendadaPara?: number | null }>(
  mensagens: T[]
): T[] {
  const seen = new Set<string>();
  return mensagens.filter((m) => {
    const key = `${m.telefone.replace(/\D/g, '')}|${JSON.stringify(m.variaveis)}|${m.agendadaPara ?? ''}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function serializeCampaignSummary(c: any, stats: CampaignStats) {
  return {
    id: c.id,
    nome: c.nome,
    canal: c.canal,
    template: c.templateNome,
    corpoCustomizado: c.corpoCustomizado ?? undefined,
    tipoAutomacao: c.tipoAutomacao ?? undefined,
    cadencia: c.cadencia,
    origem: c.origem ?? '',
    criadaEm: c.criadaEm.getTime(),
    agendadaPara: c.agendadaPara ? c.agendadaPara.getTime() : undefined,
    precoUnitario: c.precoUnitario,
    pausada: Boolean(c.pausada),
    /** "Enviar por": canal escolhido (vazio = automático). */
    senderId: c.senderId ?? undefined,
    stats,
  };
}

export function serializeMessage(m: any) {
  return {
    id: m.id,
    nome: m.nome,
    telefone: m.telefone,
    variaveis: Array.isArray(m.variaveis) ? m.variaveis : [],
    checkin: m.checkin ?? undefined,
    checkout: m.checkout ?? undefined,
    agendadaPara: m.agendadaPara ? m.agendadaPara.getTime() : undefined,
    template: m.templateNome ?? undefined,
    corpoCustomizado: m.corpoCustomizado ?? undefined,
    tipo: m.tipo ?? undefined,
    prioridade: m.prioridade,
    status: m.status,
    tentativas: m.tentativas,
    erro:
      m.erroCodigo !== null && m.erroCodigo !== undefined
        ? { codigo: m.erroCodigo, motivo: m.erroMotivo || '' }
        : undefined,
    resposta: m.resposta ?? undefined,
    wamid: m.wamid ?? undefined,
    conversaChatwoot: m.conversaChatwoot ?? undefined,
    enviadaEm: m.enviadaEm ? m.enviadaEm.getTime() : undefined,
    atualizado: m.atualizado.getTime(),
  };
}

export async function loadCampaignSummary(id: string) {
  const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id } });
  const stats = (await statsByCampaign([id])).get(id)!;
  return serializeCampaignSummary(campaign, stats);
}

interface DetailQueueAggregateRow {
  com_agendamento: boolean | null;
  proximo_envio: Date | null;
  prontas_na_fila: number;
  adiantaveis_bv: number;
  adiantaveis_vs: number;
}

export async function campaignsRoutes(app: FastifyInstance) {
  app.get('/api/campaigns', { preHandler: requireAuth }, async (request, reply) => {
    const parsed = listQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Parâmetros de paginação inválidos.' });
    }
    const { page, limit } = parsed.data;
    const now = new Date();

    const [campaigns, total, resumo] = await Promise.all([
      prisma.campaign.findMany({
        orderBy: { criadaEm: 'desc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      prisma.campaign.count(),
      getGlobalSummary(now),
    ]);
    const stats = await statsByCampaign(campaigns.map((c) => c.id));

    return {
      campanhas: campaigns.map((c) => serializeCampaignSummary(c, stats.get(c.id)!)),
      total,
      page,
      limit,
      resumo,
    };
  });

  app.get('/api/campaigns/:id', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = detailQuerySchema.safeParse(request.query);
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Filtros inválidos.' });
    }
    const { status, q, page, limit } = parsed.data;

    const campaign = await prisma.campaign.findUnique({ where: { id } });
    if (!campaign) {
      return reply.status(404).send({ error: 'Envio não encontrado.' });
    }

    const digits = q.replace(/\D/g, '');
    const isFiltered = status !== 'todos' || Boolean(q);
    const where = {
      campaignId: id,
      ...(status !== 'todos' ? { status } : {}),
      ...(q
        ? {
            OR: [
              { nome: { contains: q, mode: 'insensitive' as const } },
              ...(digits ? [{ telefone: { contains: digits } }] : []),
            ],
          }
        : {}),
    };

    const now = new Date();
    const campFuture = Boolean(campaign.agendadaPara && campaign.agendadaPara > now);
    const [statsMap, mensagens, filteredCount, queueRows] = await Promise.all([
      statsByCampaign([id]),
      prisma.campaignMessage.findMany({
        where,
        orderBy: { id: 'asc' },
        skip: (page - 1) * limit,
        take: limit,
      }),
      isFiltered ? prisma.campaignMessage.count({ where }) : Promise.resolve(null),
      prisma.$queryRaw<DetailQueueAggregateRow[]>`
        SELECT
          BOOL_OR(agendada_para IS NOT NULL) AS com_agendamento,
          MIN(agendada_para) FILTER (WHERE status = 'na_fila') AS proximo_envio,
          COUNT(*) FILTER (
            WHERE status = 'na_fila'
              AND (agendada_para IS NULL OR agendada_para <= ${now})
              AND (${!campFuture} OR prioridade > 0)
          )::int AS prontas_na_fila,
          COUNT(*) FILTER (
            WHERE status = 'na_fila' AND tipo = 'boas_vindas' AND agendada_para > ${now}
          )::int AS adiantaveis_bv,
          COUNT(*) FILTER (
            WHERE status = 'na_fila' AND tipo = 'volte_sempre' AND agendada_para > ${now}
          )::int AS adiantaveis_vs
        FROM campaign_messages
        WHERE campaign_id = ${id}`,
    ]);

    const campStats = statsMap.get(id)!;
    const totalFiltrado = filteredCount ?? campStats.total;
    const queueMeta = queueRows[0];

    const motivos = new Map<number, { codigo: number; motivo: string; qtd: number }>();
    if (campStats.falhou > 0) {
      const falhas = await prisma.campaignMessage.groupBy({
        by: ['erroCodigo', 'erroMotivo'],
        where: { campaignId: id, status: 'falhou' },
        _count: { _all: true },
      });
      for (const row of falhas) {
        const codigo = row.erroCodigo ?? 0;
        const prev = motivos.get(codigo);
        motivos.set(codigo, {
          codigo,
          motivo: prev?.motivo || row.erroMotivo || 'Falha sem detalhe',
          qtd: (prev?.qtd ?? 0) + row._count._all,
        });
      }
    }

    return {
      campanha: {
        ...serializeCampaignSummary(campaign, campStats),
        falhas: [...motivos.values()].sort((a, b) => b.qtd - a.qtd),
        temAgendamentoIndividual: Boolean(queueMeta.com_agendamento),
        /** Horário do próximo envio agendado ainda na fila (para "Agendado · próximo às ..."). */
        proximoEnvioEm: queueMeta.proximo_envio ? queueMeta.proximo_envio.getTime() : undefined,
        /** Há itens na fila, nenhum enviando agora e todos têm horário marcado no futuro. */
        aguardandoAgendamento:
          campStats.na_fila > 0 && campStats.enviando === 0 && queueMeta.prontas_na_fila === 0,
        /** Na jornada, quantos envios futuros ainda podem ser adiantados por etapa. */
        adiantaveis: {
          boas_vindas: queueMeta.adiantaveis_bv,
          volte_sempre: queueMeta.adiantaveis_vs,
        },
      },
      mensagens: mensagens.map(serializeMessage),
      totalFiltrado,
      page,
      limit,
    };
  });

  app.post(
    '/api/campaigns',
    { preHandler: requireAuth, bodyLimit: CREATE_BODY_LIMIT },
    async (request, reply) => {
      const parsed = createCampaignsBodySchema.safeParse(request.body);
      if (!parsed.success) {
        return reply.status(400).send({ error: 'Dados do envio inválidos.' });
      }

      const list = 'campaigns' in parsed.data ? parsed.data.campaigns : [parsed.data];

      const created: any[] = [];
      const baseTime = Date.now();

      for (let cIdx = 0; cIdx < list.length; cIdx++) {
        const input = list[cIdx];
        const campaignId = `c${baseTime + cIdx}`;
        const mensagens = dedupeMessages(input.mensagens);
        const tpl = await prisma.template.findUnique({ where: { nome: input.template }, select: { id: true } });
        const dupId = input.tipoAutomacao ?? tpl?.id ?? input.template;

        const [camp] = await prisma.$transaction([
          prisma.campaign.create({
            data: {
              id: campaignId,
              nome: input.nome.trim(),
              canal: input.canal,
              templateNome: input.template,
              corpoCustomizado: input.corpoCustomizado ?? null,
              tipoAutomacao: input.tipoAutomacao ?? null,
              cadencia: input.cadencia,
              origem: input.origem ?? '',
              precoUnitario: 0,
              criadaEm: new Date(baseTime + cIdx),
              agendadaPara: input.agendadaPara ? new Date(input.agendadaPara) : null,
            },
          }),
          prisma.campaignMessage.createMany({
            data: mensagens.map((m, idx) => ({
              id: `${campaignId}-${String(idx).padStart(4, '0')}`,
              campaignId,
              nome: m.nome,
              telefone: m.telefone,
              variaveis: m.variaveis,
              checkin: m.checkin ?? null,
              checkout: m.checkout ?? null,
              agendadaPara: m.agendadaPara ? new Date(m.agendadaPara) : null,
              chaveDuplicata: buildDuplicateKey(m.telefone, m.checkin, m.checkout, dupId),
              status: 'na_fila',
            })),
          }),
        ]);

        created.push(camp);
      }

      // Quem já pediu para sair não entra na fila (fica como falha com o motivo).
      await cancelOptedOutMessages();
      invalidateCampaignsSummaryCache();
      const stats = await statsByCampaign(created.map((c) => c.id));
      const serialized = created.map((c) => serializeCampaignSummary(c, stats.get(c.id)!));

      notifyDispatch();

      return reply.status(201).send({
        campanhas: serialized,
        campanha: serialized[0],
      });
    }
  );

  app.post('/api/campaigns/:id/start-now', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const parsed = startNowBodySchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: 'Etapa inválida para adiantar o envio.' });
    }
    const existing = await prisma.campaign.findUnique({ where: { id } });
    if (!existing) {
      return reply.status(404).send({ error: 'Envio não encontrado.' });
    }
    const { tipo } = parsed.data;
    if (existing.tipoAutomacao === 'jornada' && !tipo) {
      return reply.status(400).send({
        error: 'Em envios de jornada, escolha se deseja adiantar Boas-vindas ou Volte sempre.',
      });
    }

    await prisma.$transaction([
      prisma.campaign.update({
        where: { id },
        data: { agendadaPara: null },
      }),
      prisma.campaignMessage.updateMany({
        where: {
          campaignId: id,
          status: 'na_fila',
          ...(tipo ? { tipo } : {}),
        },
        data: { agendadaPara: null },
      }),
    ]);

    invalidateCampaignsSummaryCache();
    notifyDispatch();
    return { campanha: await loadCampaignSummary(id) };
  });

  app.post('/api/campaigns/:id/retry-failed', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const campaign = await prisma.campaign.findUnique({ where: { id } });

    if (!campaign) {
      return reply.status(404).send({ error: 'Envio não encontrado.' });
    }

    // Não entregável (131026) ou pediu para sair (470): reenviar não adianta.
    const res = await prisma.campaignMessage.updateMany({
      where: {
        campaignId: id,
        status: 'falhou',
        OR: [{ erroCodigo: null }, { erroCodigo: { notIn: ERROS_SEM_REENVIO } }],
      },
      data: {
        status: 'na_fila',
        tentativas: 0,
        proximaTentativaEm: null,
        erroCodigo: null,
        erroMotivo: null,
      },
    });

    if (res.count > 0) {
      invalidateCampaignsSummaryCache();
      notifyDispatch();
    }
    return { requeued: res.count };
  });

  for (const [acao, pausada] of [
    ['pause', true],
    ['resume', false],
  ] as const) {
    app.post(`/api/campaigns/:id/${acao}`, { preHandler: requireAuth }, async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.campaign.findUnique({ where: { id } });
      if (!existing) {
        return reply.status(404).send({ error: 'Envio não encontrado.' });
      }
      await prisma.campaign.update({ where: { id }, data: { pausada } });
      if (!pausada) notifyDispatch();
      return { campanha: await loadCampaignSummary(id) };
    });
  }

  /** Cancela o que ainda não saiu (fica no histórico como "Cancelado"); o que já foi enviado fica. */
  app.post('/api/campaigns/:id/cancel', { preHandler: requireAuth }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = await prisma.campaign.findUnique({ where: { id } });
    if (!existing) {
      return reply.status(404).send({ error: 'Envio não encontrado.' });
    }
    const res = await prisma.campaignMessage.updateMany({
      where: { campaignId: id, status: 'na_fila' },
      data: {
        status: 'cancelado',
        erroCodigo: null,
        erroMotivo: `Cancelado por ${request.authUser!.name}`,
        proximaTentativaEm: null,
      },
    });
    invalidateCampaignsSummaryCache();
    return { cancelados: res.count, campanha: await loadCampaignSummary(id) };
  });

  /** Consulta o provedor agora para atualizar entregas, leituras e respostas deste envio. */
  app.post(
    '/api/campaigns/:id/sync',
    { preHandler: [requireAuth, syncLimiter] },
    async (request, reply) => {
      const { id } = request.params as { id: string };
      const existing = await prisma.campaign.findUnique({ where: { id } });
      if (!existing) {
        return reply.status(404).send({ error: 'Envio não encontrado.' });
      }
      const sync = await syncDispatchedMessages({ campaignId: id });
      if (sync.atualizadas > 0) invalidateCampaignsSummaryCache();
      return { ...sync, campanha: await loadCampaignSummary(id) };
    }
  );

  app.delete('/api/campaigns/:id', { preHandler: requireAdmin }, async (request, reply) => {
    const { id } = request.params as { id: string };
    const existing = await prisma.campaign.findUnique({ where: { id } });
    if (!existing) {
      return reply.status(404).send({ error: 'Envio não encontrado.' });
    }

    await prisma.campaign.delete({ where: { id } });
    invalidateCampaignsSummaryCache();
    await recordAuditLog(request, { acao: 'campanha_excluida', alvo: existing.nome, detalhes: { campaignId: id } });
    return { ok: true };
  });

  app.post('/api/demo/reset', { preHandler: requireAdmin }, async (_request, reply) => {
    if (!env.demoMode) {
      return reply.status(403).send({ error: 'Modo demonstração desligado neste ambiente.' });
    }
    await resetDemoCampaigns();
    invalidateCampaignsSummaryCache();
    return { ok: true };
  });
}
