import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';

/**
 * Dados de demonstração. Tudo aqui é fictício: "Clínica Exemplo", "Academia Modelo", telefones
 * +55 11 90000-0xxx e e-mails @exemplo.com. Os modelos são mensagens transacionais (confirmação,
 * lembretes, acompanhamento e pós-atendimento) e os que não são resposta direta lembram como sair.
 */

const RODAPE_SAIR = 'Para não receber mais mensagens, responda SAIR.';

export const DEFAULT_TEMPLATES = [
  {
    nome: 'boas_vindas_inicio',
    titulo: 'Boas-vindas antes do início',
    canal: 'chatwoot',
    categoria: 'OPERACIONAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Seu atendimento na *{{2}}* está confirmado para *{{3}}*.

Chegue com 10 minutos de antecedência e traga um documento com foto. Se precisar remarcar, é só responder por aqui.

${RODAPE_SAIR}`,
    variaveis: ['nome', 'unidade', 'inicio'],
  },
  {
    nome: 'volte_sempre_pos_atendimento',
    titulo: 'Volte sempre · pós-atendimento',
    canal: 'chatwoot',
    categoria: 'COMERCIAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Obrigado por escolher a *{{2}}*.

De 0 a 10, quanto você nos recomendaria? Sua resposta ajuda muito a equipe.

${RODAPE_SAIR}`,
    variaveis: ['nome', 'unidade'],
  },
  {
    nome: 'lembrete_servico',
    titulo: 'Lembrete de serviço agendado',
    canal: 'chatwoot',
    categoria: 'OPERACIONAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Lembrete do seu agendamento: *{{2}}* no dia *{{3}}*, às *{{4}}*, na recepção da *{{5}}*.

Pode responder *OK* para confirmar?`,
    variaveis: ['nome', 'servico', 'data', 'horario', 'unidade'],
  },
  {
    nome: 'lembrete_fim',
    titulo: 'Lembrete de fim do período',
    canal: 'chatwoot',
    categoria: 'OPERACIONAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Seu período na *{{2}}* termina no dia *{{3}}*, às *{{4}}*.

Se quiser renovar ou remarcar, fale com a recepção por aqui mesmo.`,
    variaveis: ['nome', 'unidade', 'fim', 'horario'],
  },
  {
    nome: 'aviso_mudanca_horario',
    titulo: 'Aviso de mudança de horário',
    canal: 'chatwoot',
    categoria: 'OPERACIONAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Um aviso da equipe: o horário de *{{2}}* mudou para *{{3}}*.

Pode responder *OK* para confirmar que viu?`,
    variaveis: ['nome', 'servico', 'horario'],
  },
  {
    nome: 'acompanhamento',
    titulo: 'Acompanhamento durante o atendimento',
    canal: 'chatwoot',
    categoria: 'COMERCIAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Como está sendo a sua experiência na *{{2}}*? 😊

Se tiver alguma dúvida ou quiser ajustar algo, é só responder por aqui que a equipe ajuda.

${RODAPE_SAIR}`,
    variaveis: ['nome', 'unidade'],
  },
];

export const DEFAULT_AUTOMATIONS = [
  {
    id: 'boas_vindas',
    ativa: true,
    titulo: 'Boas-vindas antes do início',
    descricao: 'Confirma o agendamento e passa as orientações alguns dias antes da data de início.',
    referencia: 'inicio',
    direcao: 'antes',
    dias: 2,
    horario: '09:00',
    templateNome: 'boas_vindas_inicio',
  },
  {
    id: 'volte_sempre',
    ativa: true,
    titulo: 'Volte sempre pós-atendimento',
    descricao: 'Agradece e pede uma avaliação rápida depois da data de fim.',
    referencia: 'fim',
    direcao: 'depois',
    dias: 1,
    horario: '10:00',
    templateNome: 'volte_sempre_pos_atendimento',
  },
];

/** Canais de demonstração (MockChannel): nada sai da máquina. */
export const DEMO_CHANNELS = [
  { id: 'default', nomeCaixa: 'Recepção · Clínica Exemplo', numero: '+55 11 90000-0000', limiteDiario: null },
  { id: 'num-demo-academia-modelo', nomeCaixa: 'Atendimento · Academia Modelo', numero: '+55 11 90000-0001', limiteDiario: 500 },
];

const DEMO_ERRORS = [
  { codigo: 131026, motivo: 'Mensagem não entregue: o número não pode receber mensagens deste canal' },
  { codigo: 408, motivo: 'O provedor não respondeu a tempo' },
];

const DEMO_REPLIES = [
  'Obrigado! Chego por volta das 15h.',
  'Perfeito, obrigado pelo aviso.',
  'Vocês têm estacionamento?',
  'Nota 10, voltaremos!',
  'Confirmado 👍',
  'Nota 9! Equipe muito atenciosa.',
  'Posso chegar um pouco mais cedo?',
  'Tudo certo, obrigado!',
];

const DEMO_NAMES = [
  'Ana Exemplo',
  'Bruno Fictício',
  'Carla Teste',
  'Diego Modelo',
  'Elisa Demonstração',
  'Fábio Exemplo',
  'Gabriela Teste',
  'Heitor Fictício',
  'Isabela Modelo',
  'João Exemplo',
  'Karina Teste',
  'Lucas Fictício',
  'Marina Modelo',
  'Nicolas Exemplo',
  'Olívia Teste',
  'Pedro Fictício',
];

const DEMO_UNIDADES = ['Clínica Exemplo', 'Academia Modelo'];

function lcg(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

function pickDemoOutcome(rand: () => number) {
  const val = rand();
  if (val < 0.04) {
    return {
      destino: 'falhou',
      erro: rand() < 0.75 ? DEMO_ERRORS[0] : DEMO_ERRORS[1],
    };
  }
  if (val < 0.14) return { destino: 'entregue' };
  if (val < 0.72) return { destino: 'lido' };
  return { destino: 'respondido' };
}

const DEMO_VAR_DEFAULTS: Record<string, string> = {
  inicio: '05/12/2026',
  fim: '08/12/2026',
  data: '06/12',
  horario: '11:00',
  servico: 'Avaliação inicial',
};

/** Telefone fictício da faixa +55 11 90000-xxxx (não pertence a ninguém). */
export function demoPhone(index: number) {
  return `551190000${String(index % 10_000).padStart(4, '0')}`;
}

/**
 * Um envio de demonstração. Os passados já vêm com o resultado final; os futuros ficam na fila
 * e são enviados de verdade pelo worker, pelo canal mock, quando chegar a hora.
 */
function buildDemoCampaign(
  id: string,
  nome: string,
  templateNome: string,
  total: number,
  daysAgo: number,
  hoursAgo: number,
  seed: number,
  extra: { phoneOffset: number; tipoAutomacao?: string; agendadaPara?: number; senderId?: string }
) {
  const tpl = DEFAULT_TEMPLATES.find((t) => t.nome === templateNome)!;
  const rand = lcg(seed);
  const createdAtMs = Date.now() - daysAgo * 86400000 - hoursAgo * 3600000;
  const isFuture = Boolean(extra.agendadaPara && extra.agendadaPara > Date.now());
  const senderId = extra.senderId ?? 'default';

  const mensagens = Array.from({ length: total }, (_, idx) => {
    const { destino, erro } = pickDemoOutcome(rand);
    const nomeCliente = DEMO_NAMES[Math.floor(rand() * DEMO_NAMES.length)];
    const telefone = demoPhone(extra.phoneOffset + idx + 10);
    const variaveis = tpl.variaveis.map((v) => {
      if (v === 'nome') return nomeCliente.split(' ')[0];
      if (v === 'unidade') return DEMO_UNIDADES[Math.floor(rand() * DEMO_UNIDADES.length)];
      return DEMO_VAR_DEFAULTS[v];
    });

    const msgSchedule = isFuture ? extra.agendadaPara! + (idx % 3) * 86400000 : null;
    const status = isFuture ? 'na_fila' : destino;
    const enviadaEm = isFuture ? null : new Date(createdAtMs + idx * 10_000);

    return {
      id: `${id}-${String(idx).padStart(4, '0')}`,
      nome: nomeCliente,
      telefone,
      variaveis,
      inicio: DEMO_VAR_DEFAULTS.inicio,
      fim: DEMO_VAR_DEFAULTS.fim,
      agendadaPara: msgSchedule ? new Date(msgSchedule) : null,
      status,
      senderId: isFuture ? null : senderId,
      enviadaEm,
      erroCodigo: !isFuture && erro ? erro.codigo : null,
      erroMotivo: !isFuture && erro ? erro.motivo : null,
      resposta:
        !isFuture && destino === 'respondido'
          ? DEMO_REPLIES[Math.floor(rand() * DEMO_REPLIES.length)]
          : null,
      atualizado: new Date(createdAtMs + Math.floor(rand() * 3600000)),
    };
  });

  const slugOrigin = `${nome
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/\W+/g, '-')}.csv`;

  return {
    id,
    nome,
    canal: tpl.canal,
    templateNome: tpl.nome,
    tipoAutomacao: extra.tipoAutomacao ?? null,
    cadencia: 'segura',
    origem: slugOrigin,
    criadaEm: new Date(createdAtMs),
    agendadaPara: extra.agendadaPara ? new Date(extra.agendadaPara) : null,
    precoUnitario: 0,
    mensagens,
  };
}

/** Senha do usuário de demonstração (dev, testes e DEMO_MODE). Em produção o acesso vem de ADMIN_INITIAL_PASSWORD. */
export const DEV_ADMIN_PASSWORD = 'recado-demo';

/** Com senha conhecida só em dev/testes ou com DEMO_MODE explícito; em produção, senha provisória. */
function usaSenhaDeDemonstracao() {
  return !env.isProduction || env.demoMode;
}

export async function ensureBaseUserAndConfigs() {
  const existing = await prisma.user.findFirst({
    where: { OR: [{ email: env.adminEmail }, { role: 'admin' }] },
  });
  if (!existing) {
    // Produção: o 1º admin nasce sem senha e entra com a provisória (ADMIN_INITIAL_PASSWORD),
    // definindo a própria no primeiro acesso. Dev, testes e demo: senha fixa de demonstração.
    if (!usaSenhaDeDemonstracao()) {
      if (!env.adminInitialPassword) {
        throw new Error(
          `Nenhum admin cadastrado. Defina ADMIN_INITIAL_PASSWORD (e opcionalmente ADMIN_EMAIL) para criar ${env.adminEmail} no primeiro boot.`
        );
      }
      if (env.adminInitialPassword.length < 12) {
        throw new Error('ADMIN_INITIAL_PASSWORD precisa ter pelo menos 12 caracteres.');
      }
    }
    await prisma.user.create({
      data: {
        name: 'Equipe de demonstração',
        email: env.adminEmail,
        passwordHash: usaSenhaDeDemonstracao() ? await bcrypt.hash(DEV_ADMIN_PASSWORD, 10) : '',
        role: 'admin',
      },
    });
  }

  for (const tpl of DEFAULT_TEMPLATES) {
    await prisma.template.upsert({
      where: { nome: tpl.nome },
      update: {},
      create: tpl,
    });
  }

  for (const rule of DEFAULT_AUTOMATIONS) {
    await prisma.automationRule.upsert({
      where: { id: rule.id },
      update: {},
      create: rule,
    });
  }
}

/** Canais mock da demonstração, conectados e prontos (o principal vira mock se não houver outro). */
export async function ensureDemoChannels() {
  for (const ch of DEMO_CHANNELS) {
    const data = {
      provider: 'mock',
      url: '',
      accountId: '',
      inboxId: ch.id === 'default' ? 'mock' : `mock-${ch.id}`,
      token: '',
      nomeCaixa: ch.nomeCaixa,
      numero: ch.numero,
      status: 'CONNECTED',
      conectadoEm: new Date(),
      limiteDiario: ch.limiteDiario,
      pausaMotivo: null,
      ativo: true,
    };
    const existing = await prisma.whatsappConnection.findUnique({ where: { id: ch.id } });
    // Um canal principal do Chatwoot configurado pelo admin não é trocado pelo mock.
    if (existing?.provider === 'chatwoot') continue;
    await prisma.whatsappConnection.upsert({ where: { id: ch.id }, update: data, create: { id: ch.id, ...data } });
  }
}

export async function resetDemoCampaigns() {
  await ensureBaseUserAndConfigs();

  // Reseta modelos e automações para o padrão
  for (const tpl of DEFAULT_TEMPLATES) {
    await prisma.template.upsert({
      where: { nome: tpl.nome },
      update: {
        titulo: tpl.titulo,
        canal: tpl.canal,
        categoria: tpl.categoria,
        status: tpl.status,
        corpo: tpl.corpo,
        variaveis: tpl.variaveis,
      },
      create: tpl,
    });
  }

  for (const rule of DEFAULT_AUTOMATIONS) {
    await prisma.automationRule.upsert({
      where: { id: rule.id },
      update: rule,
      create: rule,
    });
  }

  await prisma.campaignMessage.deleteMany({});
  await prisma.campaign.deleteMany({});
  await ensureDemoChannels();

  const in2Days = Date.now() + 2 * 86400000;
  const in7Days = Date.now() + 7 * 86400000;

  const demos = [
    buildDemoCampaign('c6', 'Confirmação · atendimentos de 05/12 a 08/12', 'boas_vindas_inicio', 48, 0, 1, 9, {
      tipoAutomacao: 'boas_vindas',
      agendadaPara: in2Days,
      phoneOffset: 600,
    }),
    buildDemoCampaign('c5', 'Volte sempre · encerrados de 08/12 a 11/12', 'volte_sempre_pos_atendimento', 48, 0, 1, 14, {
      tipoAutomacao: 'volte_sempre',
      agendadaPara: in7Days,
      phoneOffset: 700,
    }),
    buildDemoCampaign('c4', 'Confirmação · atendimentos de 01/12', 'boas_vindas_inicio', 124, 0, 3, 11, {
      tipoAutomacao: 'boas_vindas',
      phoneOffset: 0,
    }),
    buildDemoCampaign('c3', 'Lembrete · avaliação inicial', 'lembrete_servico', 64, 1, 2, 19, {
      senderId: 'num-demo-academia-modelo',
      phoneOffset: 200,
    }),
    buildDemoCampaign('c2', 'Volte sempre · clientes de 28/11', 'volte_sempre_pos_atendimento', 96, 2, 4, 31, {
      tipoAutomacao: 'volte_sempre',
      phoneOffset: 300,
    }),
  ];

  for (const camp of demos) {
    const { mensagens, ...campaignData } = camp;
    await prisma.campaign.create({
      data: {
        ...campaignData,
        mensagens: {
          create: mensagens,
        },
      },
    });
  }

  await seedDemoClients(demos);
}

function slugEmail(nome: string, telefone: string) {
  const base = nome
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z]+/g, '.');
  return `${base}.${telefone.slice(-4)}@exemplo.com`;
}

/** Fichas de cliente e reservas fictícias a partir das mensagens da demonstração. */
async function seedDemoClients(demos: ReturnType<typeof buildDemoCampaign>[]) {
  const prefixo = demoPhone(0).slice(0, 9);
  await prisma.reserva.deleteMany({ where: { telefone: { startsWith: prefixo } } });
  await prisma.contact.deleteMany({ where: { telefone: { startsWith: prefixo } } });

  // Cada envio usa uma faixa própria de telefones: uma ficha e uma reserva por mensagem.
  const rand = lcg(42);
  const contatos = [];
  const reservas = [];
  for (const camp of demos) {
    for (const m of camp.mensagens) {
      const unidade = m.variaveis.find((v) => DEMO_UNIDADES.includes(v));
      contatos.push({
        telefone: m.telefone,
        nome: m.nome,
        email: slugEmail(m.nome, m.telefone),
        origemCliente: rand() < 0.6 ? 'Agendamento direto' : 'Indicação Exemplo',
        senderId: m.senderId,
        ultimoEnvioEm: m.enviadaEm,
        ultimaRespostaEm: m.resposta ? m.atualizado : null,
        etiquetas: rand() < 0.2 ? ['cliente frequente'] : [],
      });
      reservas.push({
        id: `res-demo-${m.telefone}`,
        telefone: m.telefone,
        nomeCliente: m.nome,
        unidade,
        inicio: new Date('2026-12-05T00:00:00Z'),
        fim: new Date('2026-12-08T00:00:00Z'),
        campaignId: camp.id,
      });
    }
  }
  await prisma.contact.createMany({ data: contatos });
  await prisma.reserva.createMany({ data: reservas });
}
