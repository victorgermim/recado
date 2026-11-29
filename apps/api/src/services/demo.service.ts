import bcrypt from 'bcryptjs';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';

/**
 * Dados de demonstração. Tudo aqui é fictício: "Pousada Exemplo", "Hotel Modelo", telefones
 * +55 11 90000-0xxx e e-mails @exemplo.com. Os modelos são mensagens transacionais (estadia,
 * lembretes, pós-estadia) e todos lembram como deixar de receber.
 */

const RODAPE_SAIR = 'Para não receber mais mensagens, responda SAIR.';

export const DEFAULT_TEMPLATES = [
  {
    nome: 'boas_vindas_checkin',
    titulo: 'Boas-vindas antes do check-in',
    canal: 'chatwoot',
    categoria: 'OPERACIONAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Sua reserva na *{{2}}* está confirmada para *{{3}}*.

O check-in começa às 14h e o café da manhã é servido das 7h às 10h. Se precisar de algo antes da chegada, é só responder por aqui.

${RODAPE_SAIR}`,
    variaveis: ['nome', 'hotel', 'checkin'],
  },
  {
    nome: 'volte_sempre_pos_estadia',
    titulo: 'Volte sempre · pós-estadia',
    canal: 'chatwoot',
    categoria: 'COMERCIAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Obrigado por se hospedar na *{{2}}*.

De 0 a 10, quanto você recomendaria a nossa hospedagem? Sua resposta ajuda muito a equipe.

${RODAPE_SAIR}`,
    variaveis: ['nome', 'hotel'],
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
    variaveis: ['nome', 'passeio', 'data', 'horario', 'hotel'],
  },
  {
    nome: 'lembrete_checkout',
    titulo: 'Lembrete de check-out',
    canal: 'chatwoot',
    categoria: 'OPERACIONAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Seu check-out na *{{2}}* é no dia *{{3}}*, até as *{{4}}*.

Se quiser deixar as malas guardadas depois desse horário, fale com a recepção. Boa viagem!`,
    variaveis: ['nome', 'hotel', 'checkout', 'horario'],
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
    variaveis: ['nome', 'passeio', 'horario'],
  },
  {
    nome: 'dicas_estadia',
    titulo: 'Dicas para a estadia',
    canal: 'chatwoot',
    categoria: 'COMERCIAL',
    status: 'PRONTO',
    idioma: 'pt_BR',
    corpo: `Olá, {{1}}! Deu tudo certo na chegada à *{{2}}*? 😊

Se quiser, mandamos por aqui os horários do café e do spa e algumas dicas de restaurantes por perto.

${RODAPE_SAIR}`,
    variaveis: ['nome', 'hotel'],
  },
];

export const DEFAULT_AUTOMATIONS = [
  {
    id: 'boas_vindas',
    ativa: true,
    titulo: 'Boas-vindas antes do check-in',
    descricao: 'Confirma a reserva e passa as informações da chegada alguns dias antes do check-in.',
    referencia: 'checkin',
    direcao: 'antes',
    dias: 2,
    horario: '09:00',
    templateNome: 'boas_vindas_checkin',
  },
  {
    id: 'volte_sempre',
    ativa: true,
    titulo: 'Volte sempre pós-estadia',
    descricao: 'Agradece a estadia e pede uma avaliação rápida depois do check-out.',
    referencia: 'checkout',
    direcao: 'depois',
    dias: 1,
    horario: '10:00',
    templateNome: 'volte_sempre_pos_estadia',
  },
];

/** Canais de demonstração (MockChannel): nada sai da máquina. */
export const DEMO_CHANNELS = [
  { id: 'default', nomeCaixa: 'Recepção · Pousada Exemplo', numero: '+55 11 90000-0000', limiteDiario: null },
  { id: 'num-demo-hotel-modelo', nomeCaixa: 'Reservas · Hotel Modelo', numero: '+55 11 90000-0001', limiteDiario: 500 },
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
  'Nota 9! Café da manhã excelente.',
  'Posso fazer o check-in mais cedo?',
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

const DEMO_HOTELS = ['Pousada Exemplo', 'Hotel Modelo'];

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
  checkin: '05/12/2026',
  checkout: '08/12/2026',
  data: '06/12',
  horario: '11:00',
  passeio: 'Massagem relaxante',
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
      if (v === 'hotel') return DEMO_HOTELS[Math.floor(rand() * DEMO_HOTELS.length)];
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
      checkin: DEMO_VAR_DEFAULTS.checkin,
      checkout: DEMO_VAR_DEFAULTS.checkout,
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
    buildDemoCampaign('c6', 'Boas-vindas · chegadas de 05/12 a 08/12', 'boas_vindas_checkin', 48, 0, 1, 9, {
      tipoAutomacao: 'boas_vindas',
      agendadaPara: in2Days,
      phoneOffset: 600,
    }),
    buildDemoCampaign('c5', 'Volte sempre · saídas de 08/12 a 11/12', 'volte_sempre_pos_estadia', 48, 0, 1, 14, {
      tipoAutomacao: 'volte_sempre',
      agendadaPara: in7Days,
      phoneOffset: 700,
    }),
    buildDemoCampaign('c4', 'Boas-vindas · chegadas de 01/12', 'boas_vindas_checkin', 124, 0, 3, 11, {
      tipoAutomacao: 'boas_vindas',
      phoneOffset: 0,
    }),
    buildDemoCampaign('c3', 'Lembrete · massagem e spa', 'lembrete_servico', 64, 1, 2, 19, {
      senderId: 'num-demo-hotel-modelo',
      phoneOffset: 200,
    }),
    buildDemoCampaign('c2', 'Volte sempre · hóspedes de 28/11', 'volte_sempre_pos_estadia', 96, 2, 4, 31, {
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
      const hotel = m.variaveis.find((v) => DEMO_HOTELS.includes(v));
      contatos.push({
        telefone: m.telefone,
        nome: m.nome,
        email: slugEmail(m.nome, m.telefone),
        agencia: rand() < 0.6 ? 'Reserva direta' : 'Agência Exemplo',
        senderId: m.senderId,
        ultimoEnvioEm: m.enviadaEm,
        ultimaRespostaEm: m.resposta ? m.atualizado : null,
        etiquetas: rand() < 0.2 ? ['hóspede frequente'] : [],
      });
      reservas.push({
        id: `res-demo-${m.telefone}`,
        telefone: m.telefone,
        nomePassageiro: m.nome,
        hotel,
        checkin: new Date('2026-12-05T00:00:00Z'),
        checkout: new Date('2026-12-08T00:00:00Z'),
        campaignId: camp.id,
      });
    }
  }
  await prisma.contact.createMany({ data: contatos });
  await prisma.reserva.createMany({ data: reservas });
}
