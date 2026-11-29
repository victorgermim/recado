import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { todayIsoInTimezone } from '@recado/shared';
import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { resetRateLimiters } from '../middleware/rate-limit.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { commitImport, contactFieldsFromExtras, ImportError, planImport } from '../services/import.service.js';

const TEL = (n: number) => `551199000${String(n).padStart(4, '0')}`;
const FMT = (n: number) => `(11) 99000-${String(n).padStart(4, '0')}`;

/** Data dd/mm/aaaa a `dias` de hoje (no fuso da operação). */
function dataRelativa(dias: number) {
  const [y, m, d] = todayIsoInTimezone(new Date(), env.sendTimezone).split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + dias));
  return `${String(dt.getUTCDate()).padStart(2, '0')}/${String(dt.getUTCMonth() + 1).padStart(2, '0')}/${dt.getUTCFullYear()}`;
}

function linha(n: number, extra: Record<string, unknown> = {}) {
  return {
    nome: `Cliente ${n} Silva`,
    telefone: FMT(n),
    unidade: 'Clínica Exemplo',
    inicio: '29/11/2099',
    fim: '03/12/2099',
    observacao: 'Sala 2',
    ...extra,
  };
}

describe('importação de listas: clientes, agendamento por cliente e duplicatas', () => {
  let app: FastifyInstance;
  let token = '';
  const auth = () => ({ authorization: `Bearer ${token}` });
  const preview = (payload: unknown) =>
    app.inject({ method: 'POST', url: '/api/imports/preview', headers: auth(), payload: payload as any });
  const importar = (payload: unknown) =>
    app.inject({ method: 'POST', url: '/api/imports', headers: auth(), payload: payload as any });

  async function limpar() {
    resetRateLimiters();
    await prisma.campaign.deleteMany({});
    await prisma.reserva.deleteMany({});
    await prisma.contact.deleteMany({ where: { telefone: { startsWith: '551199000' } } });
    await prisma.whatsappConnection.deleteMany({ where: { id: { startsWith: 'imp-' } } });
  }

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    await prisma.automationRule.updateMany({ data: { ativa: true } });
    app = await buildApp({ logger: false });
    await app.ready();
    token = (
      await app.inject({
        method: 'POST',
        url: '/api/auth/login',
        payload: { email: 'demo@exemplo.com', password: 'recado-demo' },
      })
    ).json().token;
  });

  beforeEach(limpar);

  afterAll(async () => {
    await limpar();
    await app?.close();
    await prisma.$disconnect();
  });

  it('jornada: agenda boas-vindas e volte-sempre por cliente, no horário de São Paulo', async () => {
    const res = await preview({
      nome: 'Lista novembro',
      modo: 'jornada',
      linhas: [linha(1), linha(2, { unidade: '' }), { nome: 'Sem telefone', telefone: '1234-5678' }],
    });
    expect(res.statusCode).toBe(200);
    const { resumo, atencao } = res.json();
    // Regra padrão: 2 dias antes do início às 09:00 e 1 dia depois do fim às 10:00.
    expect(new Date(resumo.primeiroEnvio).toISOString()).toBe('2099-11-27T12:00:00.000Z');
    expect(new Date(resumo.ultimoEnvio).toISOString()).toBe('2099-12-04T13:00:00.000Z');

    // Filtro por etapa específica (sem alterar regra global) e datas fora de ordem (min/max)
    const soBoasVindas = await preview({
      nome: 'Só boas-vindas',
      modo: 'jornada',
      etapas: ['boas_vindas'],
      linhas: [
        linha(1, { inicio: '29/11/2099', fim: '03/12/2099' }),
        linha(2, { inicio: '25/11/2099', fim: '30/11/2099' }),
      ],
    });
    expect(soBoasVindas.statusCode).toBe(200);
    expect(soBoasVindas.json().resumo.porTipo).toEqual({ boas_vindas: 2, volte_sempre: 0, unico: 0 });
    expect(new Date(soBoasVindas.json().resumo.primeiroEnvio).toISOString()).toBe('2099-11-23T12:00:00.000Z');
    expect(new Date(soBoasVindas.json().resumo.ultimoEnvio).toISOString()).toBe('2099-11-27T12:00:00.000Z');
    expect(resumo).toMatchObject({
      linhas: 3,
      invalidas: 1,
      clientes: 2,
      clientesNovos: 2,
      envios: 2,
      porTipo: { boas_vindas: 1, volte_sempre: 1, unico: 0 },
      sem_dados: 2,
    });
    expect(atencao).toEqual([
      expect.objectContaining({ linha: 2, tipo: 'boas_vindas', situacao: 'sem_dados' }),
      expect.objectContaining({ linha: 2, tipo: 'volte_sempre', situacao: 'sem_dados' }),
    ]);
  });

  it('grava cliente, reserva e fila; subir de novo aponta duplicata e por padrão não envia', async () => {
    const payload = {
      nome: 'Lista novembro',
      origem: 'lista.csv',
      modo: 'jornada',
      linhas: [linha(1, { extras: { 'E-mail': 'ana@x.com', Origem: 'Indicação Exemplo', CPF: ' ', Quarto: '12' } }), linha(2)],
    };
    const res = await importar(payload);
    expect(res.statusCode).toBe(201);
    const camp = res.json().campanha;
    expect(camp).toMatchObject({ nome: 'Lista novembro', tipoAutomacao: 'jornada', origem: 'lista.csv' });
    expect(camp.stats.na_fila).toBe(4);
    expect(new Date(camp.agendadaPara).toISOString()).toBe('2099-11-27T12:00:00.000Z');

    const msgs = await prisma.campaignMessage.findMany({ where: { campaignId: camp.id }, orderBy: { id: 'asc' } });
    expect(msgs.map((m) => m.templateNome).sort()).toEqual([
      'boas_vindas_inicio',
      'boas_vindas_inicio',
      'volte_sempre_pos_atendimento',
      'volte_sempre_pos_atendimento',
    ]);
    expect(msgs[0]).toMatchObject({
      telefone: TEL(1),
      tipo: 'boas_vindas',
      variaveis: ['Cliente', 'Clínica Exemplo', '29/11/2099'],
      chaveDuplicata: `${TEL(1)}|2099-11-29|2099-12-03|boas_vindas`,
    });
    expect(msgs.every((m) => m.reservaId)).toBe(true);

    const cliente = await prisma.contact.findUnique({ where: { telefone: TEL(1) }, include: { reservas: true } });
    expect(cliente).toMatchObject({ nome: 'Cliente 1 Silva', email: 'ana@x.com', origemCliente: 'Indicação Exemplo', documento: null });
    expect(cliente!.reservas).toHaveLength(1);
    expect(cliente!.reservas[0]).toMatchObject({ unidade: 'Clínica Exemplo', dadosExtras: expect.objectContaining({ Quarto: '12' }) });

    // Mesma lista de novo: tudo é duplicata e aponta o envio existente.
    const prev = (await preview(payload)).json();
    expect(prev.resumo).toMatchObject({ envios: 0, duplicata: 4, clientesNovos: 0 });
    expect(prev.atencao[0].duplicataDe).toEqual({ campanhaId: camp.id, campanhaNome: 'Lista novembro', status: 'na_fila' });
    const again = await importar(payload);
    expect(again.statusCode).toBe(400);
    expect(again.json().error).toContain('Nada para enviar');

    // O operador decide enviar mesmo assim: reaproveita cliente e reserva.
    await prisma.contact.update({ where: { telefone: TEL(1) }, data: { nome: 'Ana Editada', email: 'novo@x.com' } });
    const forcado = await importar({ ...payload, nome: 'Reenvio', duplicatas: 'incluir' });
    expect(forcado.statusCode).toBe(201);
    expect(await prisma.reserva.count({ where: { telefone: TEL(1) } })).toBe(1);
    expect(await prisma.contact.findUnique({ where: { telefone: TEL(1) } })).toMatchObject({
      nome: 'Ana Editada',
      email: 'novo@x.com',
    });
  });

  it('cliente que volta noutra data não é duplicata; repetido na própria lista é', async () => {
    await importar({ nome: 'Primeira viagem', modo: 'jornada', linhas: [linha(3)] });
    const prev = (
      await preview({
        nome: 'Volta',
        modo: 'jornada',
        linhas: [
          linha(3, { inicio: '10/01/2100', fim: '15/01/2100' }),
          linha(3, { nome: 'Esposa Silva', inicio: '10/01/2100', fim: '15/01/2100' }),
        ],
      })
    ).json();
    expect(prev.resumo).toMatchObject({ envios: 2, duplicata: 0, repetida: 2 });
  });

  it('só conta como duplicata o que está na fila ou já saiu; lista sem datas só o que está na fila', async () => {
    const base = { nome: 'Avulso', modo: 'unico', template: 'lembrete_servico' };
    const semData = { nome: 'Ana', telefone: FMT(4), variaveis: ['Ana', 'Avaliação inicial', '08:00', 'Unidade'] };
    const first = (await importar({ ...base, linhas: [semData] })).json().campanha;
    const msg = await prisma.campaignMessage.findFirstOrThrow({ where: { campaignId: first.id } });

    for (const [status, duplicata] of [
      ['na_fila', 1],
      ['enviado', 0],
      ['falhou', 0],
      ['cancelado', 0],
    ] as const) {
      await prisma.campaignMessage.update({ where: { id: msg.id }, data: { status } });
      const r = (await preview({ ...base, linhas: [semData] })).json();
      expect(r.resumo.duplicata, status).toBe(duplicata);
    }

    // Com datas, a mensagem já enviada conta (não reenvia boas-vindas do mesmo atendimento).
    const comData = { ...semData, inicio: '29/11/2099', fim: '03/12/2099' };
    const second = (await importar({ ...base, linhas: [comData] })).json().campanha;
    await prisma.campaignMessage.updateMany({ where: { campaignId: second.id }, data: { status: 'lido' } });
    expect((await preview({ ...base, linhas: [comData] })).json().resumo.duplicata).toBe(1);
  });

  it('boas-vindas de quem já chegou expira; volte-sempre atrasado sai assim que possível', async () => {
    const r = (
      await preview({
        nome: 'Atrasada',
        modo: 'jornada',
        linhas: [
          linha(5, { inicio: dataRelativa(-3), fim: dataRelativa(-2) }), // volte-sempre ontem às 10h: atrasado
          linha(6, { inicio: dataRelativa(-10), fim: dataRelativa(-8) }), // tudo velho
        ],
      })
    ).json();
    expect(r.resumo).toMatchObject({ expirada: 3, envios: 1 });
    expect(r.resumo.atrasada + r.resumo.ok).toBe(1);

    const created = (
      await importar({ nome: 'Atrasada', modo: 'jornada', linhas: [linha(5, { inicio: dataRelativa(-3), fim: dataRelativa(-2) })] })
    ).json().campanha;
    // Não fica "agendado" (há envio vencido): a fila começa a sair na janela.
    expect(created.agendadaPara).toBeUndefined();
  });

  it('quem pediu para sair não entra na fila', async () => {
    await prisma.contact.create({ data: { telefone: TEL(7), optOut: true, optOutEm: new Date() } });
    const r = (await preview({ nome: 'Lista', modo: 'jornada', linhas: [linha(7), linha(8)] })).json();
    expect(r.resumo).toMatchObject({ opt_out: 2, envios: 2 });
    expect(r.atencao.every((a: any) => a.situacao === 'opt_out')).toBe(true);
  });

  it('modo único: exige modelo válido, guarda texto editado e horário do envio', async () => {
    expect((await preview({ nome: 'X', modo: 'unico', linhas: [linha(9)] })).statusCode).toBe(400);
    expect(
      (await preview({ nome: 'X', modo: 'unico', template: 'nao_existe', linhas: [linha(9)] })).json().error
    ).toContain('modelo');

    const quando = Date.UTC(2099, 0, 1, 13, 0);
    const res = await importar({
      nome: 'Aviso',
      modo: 'unico',
      template: 'volte_sempre_pos_atendimento',
      corpoCustomizado: 'Oi {{1}}!',
      agendadaPara: quando,
      linhas: [linha(9), linha(10, { variaveis: ['Bia', ''] })],
    });
    expect(res.statusCode).toBe(201);
    const camp = res.json().campanha;
    expect(camp).toMatchObject({ agendadaPara: quando, corpoCustomizado: 'Oi {{1}}!', template: 'volte_sempre_pos_atendimento' });
    const msgs = await prisma.campaignMessage.findMany({ where: { campaignId: camp.id } });
    expect(msgs).toHaveLength(1); // a linha 10 está sem unidade
    expect(msgs[0]).toMatchObject({
      tipo: 'unico',
      corpoCustomizado: 'Oi {{1}}!',
      variaveis: ['Cliente', 'Clínica Exemplo'],
      agendadaPara: new Date(quando),
    });

    // Sem horário: sai já (dentro da janela).
    const agora = (
      await importar({ nome: 'Agora', modo: 'unico', template: 'volte_sempre_pos_atendimento', linhas: [linha(11)] })
    ).json().campanha;
    expect(agora.agendadaPara).toBeUndefined();
  });

  it('jornada sem automação ativa, número inexistente e corpo inválido são recusados', async () => {
    expect((await importar({ nome: 'X', modo: 'jornada' })).statusCode).toBe(400);
    expect((await importar({ nome: 'X', modo: 'jornada', linhas: [linha(12)], senderId: 'imp-x' })).json().error).toContain(
      'número escolhido'
    );

    await prisma.whatsappConnection.create({
      data: { id: 'imp-num', url: 'http://cw', accountId: '1', inboxId: '99', token: 't' },
    });
    const ok = await importar({ nome: 'Por número', modo: 'jornada', linhas: [linha(12)], senderId: 'imp-num' });
    expect(ok.statusCode).toBe(201);
    expect((await prisma.campaign.findUniqueOrThrow({ where: { id: ok.json().campanha.id } })).senderId).toBe('imp-num');

    await prisma.automationRule.updateMany({ data: { ativa: false } });
    try {
      const res = await preview({ nome: 'X', modo: 'jornada', linhas: [linha(13)] });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toContain('automação');
    } finally {
      await prisma.automationRule.updateMany({ data: { ativa: true } });
    }
  });

  it('família no mesmo telefone: uma reserva por cliente, um cliente, repetidas só se o operador pedir', async () => {
    const familia = [linha(16), linha(16, { nome: 'Filha Silva' }), linha(17, { fim: '' })];
    const prev = (await preview({ nome: 'Família', modo: 'jornada', linhas: familia, duplicatas: 'incluir' })).json();
    // linha 17 sem data de fim: só boas-vindas.
    expect(prev.resumo).toMatchObject({ envios: 5, repetida: 2, porTipo: { boas_vindas: 3, volte_sempre: 2 } });

    const camp = (await importar({ nome: 'Família', modo: 'jornada', linhas: familia, duplicatas: 'incluir' })).json()
      .campanha;
    expect(camp.stats.na_fila).toBe(5);
    expect(await prisma.reserva.count({ where: { telefone: TEL(16) } })).toBe(2);
    expect((await prisma.contact.findUnique({ where: { telefone: TEL(16) } }))!.nome).toBe('Cliente 16 Silva');

    // Duas campanhas com a mesmo atendimento: a prévia aponta uma delas.
    await importar({ nome: 'Família 2', modo: 'jornada', linhas: [linha(16)], duplicatas: 'incluir' });
    const again = (await preview({ nome: 'X', modo: 'jornada', linhas: [linha(16)] })).json();
    expect(again.resumo.duplicata).toBe(2);
    expect(again.atencao[0].duplicataDe.campanhaNome).toMatch(/Família/);
  });

  it('erros inesperados não viram 400 e o serviço funciona fora da rota', async () => {
    await expect(
      planImport({ nome: 'x', modo: 'unico', cadencia: 'segura', duplicatas: 'pular', apenasAtualizar: false, linhas: [] } as any)
    ).rejects.toBeInstanceOf(ImportError);
    const resDireto = await commitImport(
      { nome: 'Direto', modo: 'jornada', cadencia: 'segura', duplicatas: 'pular', apenasAtualizar: false, linhas: [linha(14)] },
      new Date('2099-01-01T12:00:00Z')
    );
    expect(resDireto).toEqual({ campaignId: `c${Date.UTC(2099, 0, 1, 12)}`, clientes: 1, reservasNovas: 1 });
    expect(contactFieldsFromExtras(undefined)).toEqual({});
    expect(contactFieldsFromExtras({ 'Origem do cliente': 'Instagram', Indicação: 'Amiga', rg: '12' })).toEqual({
      origemCliente: 'Instagram',
      documento: '12',
    });
    // Cabeçalhos antigos continuam caindo na origem do cliente.
    expect(contactFieldsFromExtras({ Agência: 'Azul' })).toEqual({ origemCliente: 'Azul' });
    expect(contactFieldsFromExtras({ 'Agência_Operadora': 'Azul' })).toEqual({ origemCliente: 'Azul' });

    const spy = prisma.template.findMany;
    (prisma.template as any).findMany = async () => {
      throw new Error('banco fora');
    };
    try {
      const res = await preview({ nome: 'X', modo: 'jornada', linhas: [linha(15)] });
      expect(res.statusCode).toBe(500);
      const res2 = await importar({ nome: 'X', modo: 'jornada', linhas: [linha(15)] });
      expect(res2.statusCode).toBe(500);
    } finally {
      (prisma.template as any).findMany = spy;
    }
  });

  it('chave de duplicata usa o ID da regra na jornada e o ID do modelo no envio único', async () => {
    await importar({ nome: 'Semana 1', modo: 'jornada', linhas: [linha(21)] });
    // Mesmo se o admin trocar o template da regra de boas-vindas, a etapa continua sendo duplicata.
    const original = await prisma.automationRule.findUniqueOrThrow({ where: { id: 'boas_vindas' } });
    await prisma.automationRule.update({
      where: { id: 'boas_vindas' },
      data: { templateNome: 'acompanhamento' },
    });
    try {
      const prev = (await preview({ nome: 'Semana 1 cumulativa', modo: 'jornada', linhas: [linha(21)] })).json();
      expect(prev.resumo).toMatchObject({ envios: 0, duplicata: 2 });
    } finally {
      await prisma.automationRule.update({
        where: { id: 'boas_vindas' },
        data: { templateNome: original.templateNome },
      });
    }

    const tpl = await prisma.template.findUniqueOrThrow({ where: { nome: 'volte_sempre_pos_atendimento' } });
    const unico = (await importar({ nome: 'Avulso ID', modo: 'unico', template: 'volte_sempre_pos_atendimento', linhas: [linha(22)] }))
      .json().campanha;
    const msg = await prisma.campaignMessage.findFirstOrThrow({ where: { campaignId: unico.id } });
    expect(msg.chaveDuplicata).toBe(`${TEL(22)}|2099-11-29|2099-12-03|${tpl.id}`);
  });

  it('salva todas as reservas da família mesmo pulando repetidas e permite apenas atualizar quando 100% é duplicata', async () => {
    // 1. Família no mesmo telefone com duplicatas='pular' (padrão): 2 reservas salvas, só 2 mensagens na fila.
    const familia = [
      linha(25),
      linha(25, { nome: 'Esposa 25 Silva', extras: { Origem: 'Indicação Exemplo', 'E-mail': 'familia25@x.com', CPF: '111.222.333-44' } }),
      linha(25, { nome: 'Filho 25 Silva', extras: { Origem: 'Outra', 'E-mail': 'outro@x.com', CPF: '999' } }),
    ];
    const r1 = await importar({ nome: 'Família Padrão', modo: 'jornada', linhas: familia });
    expect(r1.statusCode).toBe(201);
    expect(r1.json().campanha.stats.na_fila).toBe(2);
    expect(r1.json().atualizados).toEqual({ clientes: 1, reservasNovas: 3 });

    const cli = await prisma.contact.findUniqueOrThrow({
      where: { telefone: TEL(25) },
      include: { reservas: true },
    });
    expect(cli).toMatchObject({
      nome: 'Cliente 25 Silva',
      origemCliente: 'Indicação Exemplo',
      email: 'familia25@x.com',
      documento: '111.222.333-44',
    });
    expect(cli.reservas).toHaveLength(3);

    // 2. Lista 100% duplicata com apenasAtualizar=true: enriquece campos vazios e adiciona novo acompanhante sem criar envio.
    await prisma.contact.update({ where: { telefone: TEL(25) }, data: { email: null } });
    const atualiza = await importar({
      nome: 'Só cadastro',
      modo: 'jornada',
      apenasAtualizar: true,
      linhas: [
        ...familia,
        linha(25, { nome: 'Avó 25 Silva', extras: { 'E-mail': 'avo@x.com' } }),
      ],
    });
    expect(atualiza.statusCode).toBe(200);
    expect(atualiza.json()).toEqual({
      campanha: null,
      atualizados: { clientes: 1, reservasNovas: 1 },
    });
    expect((await prisma.contact.findUniqueOrThrow({ where: { telefone: TEL(25) } })).email).toBe('familia25@x.com');
    expect(await prisma.reserva.count({ where: { telefone: TEL(25) } })).toBe(4);

    // 3. Lista sem nenhum telefone válido é recusada.
    const invalida = await importar({
      nome: 'Sem válidos',
      modo: 'jornada',
      apenasAtualizar: true,
      linhas: [{ nome: 'Sem Fone', telefone: '12345678' }],
    });
    expect(invalida.statusCode).toBe(400);
    expect(invalida.json().error).toContain('telefone válido');
  });

  // Teste de carga: leva ~6 s sozinho e mais na suíte completa (banco compartilhado).
  it('importa 5.000 clientes (10.000 envios na jornada) em lotes de 1.000 e detecta duplicatas em lote', { timeout: 60_000 }, async () => {
    const linhas5k = Array.from({ length: 5000 }, (_, i) => ({
      nome: `Pax Lote ${i}`,
      telefone: `551196${String(1000000 + i)}`,
      unidade: 'Clínica Exemplo',
      inicio: '29/11/2099',
      fim: '03/12/2099',
      observacao: 'Sala 2',
    }));
    try {
      const res = await importar({ nome: 'Lote 5k', modo: 'jornada', linhas: linhas5k });
      expect(res.statusCode).toBe(201);
      expect(res.json().campanha.stats.na_fila).toBe(10_000);
      expect(res.json().atualizados).toEqual({ clientes: 5000, reservasNovas: 5000 });

      const prev = await preview({ nome: 'Lote 5k dup', modo: 'jornada', linhas: linhas5k });
      expect(prev.statusCode).toBe(200);
      expect(prev.json().resumo).toMatchObject({ clientes: 5000, envios: 0, duplicata: 10_000 });
    } finally {
      await prisma.campaign.deleteMany({ where: { nome: 'Lote 5k' } });
      await prisma.contact.deleteMany({ where: { telefone: { startsWith: '551196' } } });
    }
  });
});
