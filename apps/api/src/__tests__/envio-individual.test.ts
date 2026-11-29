import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

vi.mock('../services/chatwoot.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../services/chatwoot.service.js')>();
  return {
    ...actual,
    sendMessageViaChatwoot: vi.fn(),
    checkPhoneOnWhatsapp: vi.fn().mockResolvedValue({ onWhatsapp: true }),
  };
});

import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { sendMessageViaChatwoot } from '../services/chatwoot.service.js';
import { sendNextMessage } from '../workers/dispatch.worker.js';

const mockedSend = vi.mocked(sendMessageViaChatwoot);
const TEL = '5511977000001';
const T0 = new Date('2026-12-01T15:00:00Z'); // 12:00 em São Paulo

describe('adiantar envio e mensagem individual', () => {
  let app: FastifyInstance;
  let token = '';
  const auth = () => ({ authorization: `Bearer ${token}` });
  const post = (url: string, payload?: unknown) =>
    app.inject({ method: 'POST', url, headers: auth(), payload: payload as any });

  async function limpar() {
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({ where: { telefone: { startsWith: '551197700' } } });
    await prisma.whatsappConnection.deleteMany({ where: { id: { startsWith: 'ind-' } } });
  }

  async function conectarDefault() {
    const base = {
      url: 'https://chatwoot.exemplo.com',
      accountId: '3',
      inboxId: '7',
      token: 'token-individual',
      status: 'CONNECTED',
      ativo: true,
      proximoEnvioEm: null,
      pausaMotivo: null,
      falhasSeguidas: 0,
      limiteDiario: null,
    };
    await prisma.whatsappConnection.upsert({
      where: { id: 'default' },
      update: base,
      create: { id: 'default', ...base },
    });
  }

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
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

  beforeEach(async () => {
    await limpar();
    mockedSend.mockReset();
    mockedSend.mockResolvedValue({ contactId: 1, conversaId: 2, mensagemId: 'cw-1' } as any);
    env.sendWindow = null;
    await conectarDefault();
    await prisma.contact.create({
      data: {
        telefone: TEL,
        nome: 'Ana Souza',
        reservas: {
          create: [
            {
              id: 'ind-r1',
              nomeCliente: 'Ana Souza',
              unidade: 'Clínica Exemplo',
              inicio: new Date('2026-12-10'),
              fim: new Date('2026-12-15'),
              observacao: 'Sala 2',
            },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await limpar();
    env.sendWindow = null;
    await prisma.whatsappConnection.updateMany({
      where: { id: 'default' },
      data: { token: '', status: 'DISCONNECTED', proximoEnvioEm: null },
    });
    await app?.close();
    await prisma.$disconnect();
  });

  async function campanhaAgendada() {
    await prisma.campaign.create({
      data: {
        id: 'ind-camp',
        nome: 'Lista dezembro',
        templateNome: 'boas_vindas_inicio',
        criadaEm: new Date('2026-11-01T12:00:00Z'),
        agendadaPara: new Date('2026-12-08T12:00:00Z'),
        mensagens: {
          create: [
            {
              id: 'ind-camp-0',
              nome: 'Outro',
              telefone: '5511977000009',
              variaveis: ['Outro', 'Unidade', '10/12', 'Sala 3'],
              agendadaPara: new Date('2026-12-08T12:00:00Z'),
            },
            {
              id: 'ind-camp-1',
              nome: 'Ana Souza',
              telefone: TEL,
              variaveis: ['Ana', 'Clínica Exemplo', '10/12/2026'],
              agendadaPara: new Date('2026-12-08T12:00:00Z'),
            },
          ],
        },
      },
    });
  }

  it('adianta uma mensagem agendada: sai à frente, mas só dentro do horário de envio', async () => {
    await campanhaAgendada();
    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'fila_vazia' });

    const res = await post('/api/messages/ind-camp-1/send-now');
    expect(res.statusCode).toBe(200);
    expect(res.json().mensagem).toMatchObject({ id: 'ind-camp-1', prioridade: 10 });
    expect(res.json().mensagem).not.toHaveProperty('agendadaPara');

    // Fora da janela: espera.
    env.sendWindow = { inicio: '08:00', fim: '11:00' };
    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'fora_da_janela' });
    env.sendWindow = { inicio: '08:00', fim: '20:00' };
    expect(await sendNextMessage('default', T0)).toMatchObject({ resultado: 'enviado' });
    expect(mockedSend.mock.calls[0][2]).toBe(TEL);
    const outra = await prisma.campaignMessage.findUniqueOrThrow({ where: { id: 'ind-camp-0' } });
    expect(outra.status).toBe('na_fila');

    // Já enviada, inexistente ou envio pausado não adiantam.
    expect((await post('/api/messages/ind-camp-1/send-now')).statusCode).toBe(409);
    expect((await post('/api/messages/nao-existe/send-now')).statusCode).toBe(404);
    await prisma.campaign.update({ where: { id: 'ind-camp' }, data: { pausada: true } });
    const pausada = await post('/api/messages/ind-camp-0/send-now');
    expect(pausada.statusCode).toBe(409);
    expect(pausada.json().error).toContain('pausado');
  });

  it('mensagem nova para um cliente: variáveis do cadastro, envio do dia reaproveitado e prioridade', async () => {
    const res = await post(`/api/contacts/${TEL}/messages`, { template: 'boas_vindas_inicio' });
    expect(res.statusCode).toBe(201);
    const { mensagem, campanha } = res.json();
    expect(mensagem).toMatchObject({
      telefone: TEL,
      tipo: 'individual',
      prioridade: 10,
      template: 'boas_vindas_inicio',
      variaveis: ['Ana', 'Clínica Exemplo', '10/12/2026'],
    });
    expect(campanha.nome).toMatch(/^Envios individuais · \d{2}\/\d{2}$/);

    const segunda = await post(`/api/contacts/${TEL}/messages`, {
      template: 'volte_sempre_pos_atendimento',
      corpoCustomizado: 'Oi {{1}}, obrigado!',
    });
    expect(segunda.json().campanha.id).toBe(campanha.id);
    expect(await prisma.campaignMessage.count({ where: { campaignId: campanha.id } })).toBe(2);

    expect(await sendNextMessage('default', new Date())).toMatchObject({ resultado: 'enviado' });
    expect(mockedSend).toHaveBeenCalledTimes(1);
  });

  it('pede as variáveis que faltam; recusa modelo, cliente, número e telefone inválidos e quem saiu', async () => {
    await prisma.reserva.deleteMany({ where: { telefone: TEL } });
    const faltando = await post(`/api/contacts/${TEL}/messages`, { template: 'boas_vindas_inicio' });
    expect(faltando.statusCode).toBe(400);
    expect(faltando.json()).toMatchObject({ faltando: ['unidade', 'inicio'] });

    const ok = await post(`/api/contacts/${TEL}/messages`, {
      template: 'boas_vindas_inicio',
      variaveis: ['Ana', 'Clínica X', '10/12'],
    });
    expect(ok.statusCode).toBe(201);

    expect((await post(`/api/contacts/${TEL}/messages`, {})).statusCode).toBe(400);
    expect((await post(`/api/contacts/${TEL}/messages`, { template: 'nao_existe' })).statusCode).toBe(400);
    expect((await post('/api/contacts/123/messages', { template: 'volte_sempre_pos_atendimento' })).statusCode).toBe(400);
    expect((await post('/api/contacts/5511977000099/messages', { template: 'volte_sempre_pos_atendimento' })).statusCode).toBe(404);
    expect(
      (await post(`/api/contacts/${TEL}/messages`, { template: 'volte_sempre_pos_atendimento', variaveis: ['A', 'B'], senderId: 'x' }))
        .statusCode
    ).toBe(400);

    await prisma.contact.update({ where: { telefone: TEL }, data: { optOut: true } });
    const saiu = await post(`/api/contacts/${TEL}/messages`, { template: 'volte_sempre_pos_atendimento', variaveis: ['A', 'B'] });
    expect(saiu.statusCode).toBe(409);
  });

  it('número escolhido vira o envio do dia daquele número; cliente sem nome usa a reserva ou o telefone', async () => {
    const numeros = [
      { id: 'ind-n1', nomeCaixa: 'Canal 1', numero: '+5511900000001' },
      { id: 'ind-n2', nomeCaixa: null, numero: '+5511900000002' },
      { id: 'ind-n3', nomeCaixa: null, numero: null },
    ];
    for (const n of numeros) {
      await prisma.whatsappConnection.create({
        data: { ...n, url: 'http://cw', accountId: '3', inboxId: n.id, token: 't', status: 'CONNECTED' },
      });
    }
    await prisma.contact.update({ where: { telefone: TEL }, data: { nome: null } });
    const nomes: string[] = [];
    for (const n of numeros) {
      const res = await post(`/api/contacts/${TEL}/messages`, { template: 'volte_sempre_pos_atendimento', senderId: n.id });
      expect(res.statusCode).toBe(201);
      nomes.push(res.json().campanha.nome);
      expect(res.json().mensagem.nome).toBe('Ana Souza'); // da reserva
      const camp = await prisma.campaign.findUniqueOrThrow({ where: { id: res.json().campanha.id } });
      expect(camp.senderId).toBe(n.id);
    }
    expect(nomes.map((n) => n.split(' · ')[2])).toEqual(['Canal 1', '+5511900000002', 'ind-n3']);

    // Sem nome nem reserva: o telefone identifica; variáveis a menos contam como faltando.
    await prisma.reserva.deleteMany({ where: { telefone: TEL } });
    const curto = await post(`/api/contacts/${TEL}/messages`, { template: 'volte_sempre_pos_atendimento', variaveis: ['Ana'] });
    expect(curto.json().faltando).toEqual(['unidade']);
    const semNome = await post(`/api/contacts/${TEL}/messages`, { template: 'volte_sempre_pos_atendimento', variaveis: ['Ana', 'Unidade'] });
    expect(semNome.json().mensagem.nome).toBe(TEL);
    expect((await app.inject({ method: 'POST', url: `/api/contacts/${TEL}/messages`, headers: auth() })).statusCode).toBe(400);
  });

  it('detalhe do envio informa o próximo envio agendado', async () => {
    await campanhaAgendada();
    const res = await app.inject({ method: 'GET', url: '/api/campaigns/ind-camp', headers: auth() });
    expect(res.json().campanha.proximoEnvioEm).toBe(Date.UTC(2026, 11, 8, 12));
  });
});
