import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { criarUsuarioNoBanco } from './helpers/usuarios.js';
import { maskDocument } from '../routes/contacts.routes.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';

const OP_EMAIL = 'operador.clientes@exemplo.com';
const TEL_A = '5511988000001';
const TEL_B = '5511988000002';

describe('cadastro de clientes e campos livres', () => {
  let app: FastifyInstance;
  let adminToken = '';
  let opToken = '';
  const as = (token: string) => ({ authorization: `Bearer ${token}` });
  const get = (url: string, token = adminToken) => app.inject({ method: 'GET', url, headers: as(token) });
  const patch = (url: string, payload: unknown, token = adminToken) =>
    app.inject({ method: 'PATCH', url, headers: as(token), payload: payload as any });

  async function limpar() {
    await prisma.campaign.deleteMany({});
    await prisma.contact.deleteMany({ where: { telefone: { startsWith: '551198800' } } });
    await prisma.auditLog.deleteMany({});
    await prisma.campoCliente.deleteMany({});
  }

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');
    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    app = await buildApp({ logger: false });
    await app.ready();
    const login = (email: string, password: string) =>
      app.inject({ method: 'POST', url: '/api/auth/login', payload: { email, password } });
    adminToken = (await login('demo@exemplo.com', 'recado-demo')).json().token;
    await criarUsuarioNoBanco({ name: 'Operadora Clientes', email: OP_EMAIL, password: 'senha-op-123' });
    opToken = (await login(OP_EMAIL, 'senha-op-123')).json().token;
  });

  beforeEach(async () => {
    await limpar();
    await prisma.contact.create({
      data: {
        telefone: TEL_A,
        nome: 'Ana Souza',
        email: 'ana@exemplo.com',
        documento: '123.456.789-09',
        agencia: 'Operadora Teste',
        etiquetas: ['VIP'],
      },
    });
    await prisma.contact.create({
      data: {
        telefone: TEL_B,
        nome: 'Bruno Lima',
        ultimoEnvioEm: new Date('2026-11-01T12:00:00Z'),
        ultimaRespostaEm: new Date('2026-11-01T13:00:00Z'),
        reservas: { create: [{ id: 'cli-r4', nomePassageiro: 'Bruno Lima' }] },
      },
    });
    await prisma.contact.create({ data: { telefone: '5511988000003' } });
    await prisma.campaign.create({
      data: {
        id: 'cli-camp',
        nome: 'Lista dezembro',
        templateNome: 'boas_vindas_inicio',
        mensagens: {
          create: [
            {
              id: 'cli-camp-0',
              nome: 'Ana Souza',
              telefone: TEL_A,
              variaveis: [],
              status: 'na_fila',
              agendadaPara: new Date('2099-01-02T12:00:00Z'),
              templateNome: 'volte_sempre_pos_atendimento',
              tipo: 'volte_sempre',
            },
            {
              id: 'cli-camp-1',
              nome: 'Ana Souza',
              telefone: TEL_A,
              variaveis: [],
              status: 'lido',
              enviadaEm: new Date('2026-11-02T12:00:00Z'),
            },
          ],
        },
        reservas: {
          create: [
            { id: 'cli-r1', telefone: TEL_A, nomePassageiro: 'Ana Souza', inicio: new Date('2099-01-01'), unidade: 'Clínica Exemplo' },
            { id: 'cli-r2', telefone: TEL_A, nomePassageiro: 'Ana Souza', inicio: new Date('2098-01-01') },
            { id: 'cli-r3', telefone: TEL_A, nomePassageiro: 'Filha', inicio: null },
          ],
        },
      },
    });
  });

  afterAll(async () => {
    await limpar();
    await prisma.user.deleteMany({ where: { email: OP_EMAIL } });
    await app?.close();
    await prisma.$disconnect();
  });

  it('lista com busca por nome, e-mail ou telefone, filtros e próximo envio', async () => {
    const todos = (await get('/api/contacts?limit=200')).json();
    const ana = todos.clientes.find((c: any) => c.telefone === TEL_A);
    expect(ana).toMatchObject({
      nome: 'Ana Souza',
      reservas: 3,
      ultimaReserva: { id: 'cli-r1', inicio: '2099-01-01', unidade: 'Clínica Exemplo' },
      envioPendente: { quantidade: 1, proximoEm: Date.UTC(2099, 0, 2, 12) },
      documento: '123.456.789-09',
    });
    const bruno = todos.clientes.find((c: any) => c.telefone === TEL_B);
    expect(bruno).toMatchObject({
      ultimoEnvioEm: Date.UTC(2026, 10, 1, 12),
      ultimaRespostaEm: Date.UTC(2026, 10, 1, 13),
      ultimaReserva: { id: 'cli-r4' },
    });
    expect(bruno.ultimaReserva).not.toHaveProperty('campanhaId');
    expect(bruno.envioPendente).toBeUndefined();
    const semNome = todos.clientes.find((c: any) => c.telefone === '5511988000003');
    expect(semNome).not.toHaveProperty('nome');
    expect(semNome.ultimaReserva).toBeUndefined();

    // Só os telefones deste teste: outros arquivos podem deixar clientes no banco de teste.
    const busca = async (qs: string) =>
      (await get(`/api/contacts?limit=200&${qs}`))
        .json()
        .clientes.map((c: any) => c.telefone)
        .filter((t: string) => t.startsWith('551198800'));
    expect(await busca('q=ana')).toEqual([TEL_A]);
    expect(await busca('q=exemplo.com')).toEqual([TEL_A]);
    expect(await busca('q=88000002')).toEqual([TEL_B]);
    expect(await busca('etiqueta=VIP')).toEqual([TEL_A]);
    expect(await busca('agencia=operadora%20teste')).toEqual([TEL_A]);
    expect((await get('/api/contacts?page=0')).statusCode).toBe(400);

    // Operador vê o documento mascarado.
    const op = (await get(`/api/contacts?q=${TEL_A}`, opToken)).json().clientes[0];
    expect(op.documento).toBe('•••• 9-09');
  });

  it('ficha: cadastro, atendimentos (mais recente primeiro) e mensagens de todos os envios', async () => {
    expect((await get('/api/contacts/123')).statusCode).toBe(400);
    expect((await get('/api/contacts/5511988009999')).statusCode).toBe(404);
    const body = (await get(`/api/contacts/${encodeURIComponent('(11) 98800-0001')}`)).json();
    expect(body.cliente).toMatchObject({ telefone: TEL_A, agencia: 'Operadora Teste', etiquetas: ['VIP'] });
    expect(body.reservas.map((r: any) => r.id)).toEqual(['cli-r1', 'cli-r2', 'cli-r3']);
    expect(body.mensagens[0]).toMatchObject({
      id: 'cli-camp-0',
      campanhaNome: 'Lista dezembro',
      template: 'volte_sempre_pos_atendimento',
      tipo: 'volte_sempre',
      status: 'na_fila',
    });
    expect(body.mensagens[1]).toMatchObject({ template: 'boas_vindas_inicio', enviadaEm: Date.UTC(2026, 10, 2, 12) });
    expect(body.mensagens[1]).not.toHaveProperty('tipo');
    expect((await get(`/api/contacts/${TEL_A}`, opToken)).json().cliente.documento).toBe('•••• 9-09');
  });

  it('edita o cadastro; documento já preenchido só o admin troca; campos livres validados', async () => {
    expect((await patch('/api/contacts/123', {})).statusCode).toBe(400);
    expect((await patch(`/api/contacts/${TEL_A}`, { email: 'não é email' })).statusCode).toBe(400);
    expect((await patch('/api/contacts/5511988009999', {})).statusCode).toBe(404);
    const semCorpo = await app.inject({ method: 'PATCH', url: `/api/contacts/${TEL_B}`, headers: as(adminToken) });
    expect(semCorpo.statusCode).toBe(200);

    expect((await patch(`/api/contacts/${TEL_A}`, { documento: '000' }, opToken)).statusCode).toBe(403);
    const op = await patch(`/api/contacts/${TEL_B}`, { documento: 'AB123456', etiquetas: ['Grupo', 'Grupo'] }, opToken);
    expect(op.statusCode).toBe(200);
    expect(op.json().cliente).toMatchObject({ documento: '•••• 3456', etiquetas: ['Grupo'] });

    const campo = (
      await app.inject({
        method: 'POST',
        url: '/api/contact-fields',
        headers: as(adminToken),
        payload: { rotulo: 'Número do quarto', tipo: 'numero' },
      })
    ).json().campo;
    expect(campo.chave).toBe('numero_do_quarto');
    expect((await patch(`/api/contacts/${TEL_A}`, { camposExtras: { inexistente: 'x' } })).json().error).toContain(
      'inexistente'
    );
    await patch(`/api/contacts/${TEL_A}`, { camposExtras: { numero_do_quarto: 12 } });
    const res = await patch(`/api/contacts/${TEL_A}`, {
      nome: ' Ana Maria ',
      email: '',
      observacoes: 'Cadeirante',
      camposExtras: { numero_do_quarto: null },
    });
    expect(res.json().cliente).not.toHaveProperty('email');
    expect(res.json().cliente).toMatchObject({
      nome: 'Ana Maria',
      observacoes: 'Cadeirante',
      agencia: 'Operadora Teste',
      camposExtras: { numero_do_quarto: null },
    });
  });

  it('campos livres: só admin cria/edita/remove; lista exige opções; nome repetido ou inválido recusado', async () => {
    const post = (payload: unknown, token = adminToken) =>
      app.inject({ method: 'POST', url: '/api/contact-fields', headers: as(token), payload: payload as any });
    expect((await post({ rotulo: 'X' }, opToken)).statusCode).toBe(403);
    expect((await post({})).statusCode).toBe(400);
    const vazio = await app.inject({ method: 'POST', url: '/api/contact-fields', headers: as(adminToken) });
    expect(vazio.statusCode).toBe(400);
    expect((await post({ rotulo: 'Preferência', tipo: 'lista' })).statusCode).toBe(400);
    const lista = (await post({ rotulo: 'Preferência', tipo: 'lista', opcoes: ['Janela', 'Corredor'] })).json().campo;
    expect(lista).toMatchObject({ chave: 'preferencia', ordem: 0, opcoes: ['Janela', 'Corredor'] });
    expect((await post({ rotulo: 'preferência' })).statusCode).toBe(409);
    expect((await post({ rotulo: '!!!' })).statusCode).toBe(409);
    await post({ rotulo: 'Aniversário', tipo: 'data' });

    const campos = (await get('/api/contact-fields', opToken)).json().campos;
    expect(campos.map((c: any) => c.chave)).toEqual(['preferencia', 'aniversario']);

    const edit = (id: string, payload: unknown) =>
      app.inject({ method: 'PATCH', url: `/api/contact-fields/${id}`, headers: as(adminToken), payload: payload as any });
    expect((await edit(lista.id, { ordem: -1 })).statusCode).toBe(400);
    expect((await edit('nao-existe', {})).statusCode).toBe(404);
    const editVazio = await app.inject({ method: 'PATCH', url: `/api/contact-fields/${lista.id}`, headers: as(adminToken) });
    expect(editVazio.statusCode).toBe(200);
    expect((await edit(lista.id, { ativo: false, rotulo: 'Assento' })).json().campo).toMatchObject({
      ativo: false,
      rotulo: 'Assento',
    });

    const del = (id: string) => app.inject({ method: 'DELETE', url: `/api/contact-fields/${id}`, headers: as(adminToken) });
    expect((await del('nao-existe')).statusCode).toBe(404);
    expect((await del(lista.id)).json()).toEqual({ ok: true });
    expect(maskDocument('123')).toBe('••••');
    expect(maskDocument(null)).toBeNull();
  });

  it('cadastra cliente manualmente (operador ou admin), recusa duplicado/inválido e mascara documento em reservas.dadosExtras', async () => {
    const campo = (
      await app.inject({
        method: 'POST',
        url: '/api/contact-fields',
        headers: as(adminToken),
        payload: { rotulo: 'Idioma', tipo: 'texto' },
      })
    ).json().campo;
    expect(campo.chave).toBe('idioma');

    const postContact = (payload?: unknown, token = opToken) =>
      app.inject({ method: 'POST', url: '/api/contacts', headers: as(token), payload: payload as any });

    expect((await postContact()).statusCode).toBe(400);
    expect((await postContact({ nome: '', telefone: '(11) 98800-0010' })).statusCode).toBe(400);
    expect((await postContact({ nome: 'Novo', telefone: '1234-5678' })).statusCode).toBe(400);
    expect(
      (await postContact({ nome: 'Novo', telefone: '(11) 98800-0010', camposExtras: { nao_existe: 'x' } })).statusCode
    ).toBe(400);
    // Telefone já existente -> 409 com o número normalizado
    const dup = await postContact({ nome: 'Outra Ana', telefone: '(11) 98800-0001' });
    expect(dup.statusCode).toBe(409);
    expect(dup.json()).toMatchObject({ telefone: TEL_A });

    // Operador cria cliente completo: vê o documento mascarado; admin vê completo
    const criadoOp = await postContact({
      nome: ' Carlos Manual ',
      telefone: '(11) 98800-0010',
      email: 'carlos@x.com',
      documento: '987.654.321-00',
      agencia: 'Azul Viagens',
      observacoes: 'Prefere manhã',
      etiquetas: ['VIP', 'VIP'],
      camposExtras: { idioma: 'Espanhol' },
    });
    expect(criadoOp.statusCode).toBe(201);
    expect(criadoOp.json().cliente).toMatchObject({
      telefone: '5511988000010',
      nome: 'Carlos Manual',
      email: 'carlos@x.com',
      documento: '•••• 1-00',
      agencia: 'Azul Viagens',
      etiquetas: ['VIP'],
      camposExtras: { idioma: 'Espanhol' },
    });
    expect((await get('/api/contacts/5511988000010', adminToken)).json().cliente.documento).toBe('987.654.321-00');

    // Admin cria cliente mínimo (sem campos opcionais)
    const criadoMin = await postContact({ nome: 'Mínimo', telefone: '(11) 98800-0011' }, adminToken);
    expect(criadoMin.statusCode).toBe(201);
    expect(criadoMin.json().cliente).toMatchObject({ telefone: '5511988000011', nome: 'Mínimo', etiquetas: [], camposExtras: {} });

    // LGPD: CPF/RG/Passaporte dentro de reservas.dadosExtras também ficam mascarados para operador
    await prisma.reserva.create({
      data: {
        id: 'cli-lgpd-r1',
        telefone: '5511988000010',
        nomePassageiro: 'Carlos Manual',
        inicio: new Date('2099-05-01'),
        dadosExtras: { CPF: '987.654.321-00', RG: '12', Passaporte: '', Quarto: '302' },
      },
    });
    const fichaOp = (await get('/api/contacts/5511988000010', opToken)).json();
    expect(fichaOp.reservas[0].dadosExtras).toEqual({
      CPF: '•••• 1-00',
      RG: '••••',
      Passaporte: '',
      Quarto: '302',
    });
    const listaOp = (await get('/api/contacts?q=5511988000010', opToken)).json().clientes[0];
    expect(listaOp.ultimaReserva.dadosExtras.CPF).toBe('•••• 1-00');

    const fichaAdmin = (await get('/api/contacts/5511988000010', adminToken)).json();
    expect(fichaAdmin.reservas[0].dadosExtras.CPF).toBe('987.654.321-00');
  });

  it('exclui e anonimiza cliente por solicitação LGPD (só admin) e registra na trilha de auditoria', async () => {
    const del = (tel: string, token = adminToken) =>
      app.inject({ method: 'DELETE', url: `/api/contacts/${tel}`, headers: as(token) });

    expect((await del(TEL_A, opToken)).statusCode).toBe(403);
    expect((await del('123')).statusCode).toBe(400);
    expect((await del('5511988009999')).statusCode).toBe(404);

    const antes = await prisma.campaignMessage.findMany({ where: { telefone: TEL_A }, orderBy: { id: 'asc' } });
    const ok = await del(TEL_A);
    expect(ok.statusCode).toBe(200);
    expect(ok.json()).toEqual({ ok: true, optOutMantido: false });

    expect(await prisma.contact.findUnique({ where: { telefone: TEL_A } })).toBeNull();
    expect(await prisma.reserva.count({ where: { telefone: TEL_A } })).toBe(0);

    // No histórico, nem o telefone fica: vira um pseudônimo aleatório; os números do envio continuam.
    expect(await prisma.campaignMessage.count({ where: { telefone: TEL_A } })).toBe(0);
    const msgs = await prisma.campaignMessage.findMany({
      where: { id: { in: antes.map((m) => m.id) } },
      orderBy: { id: 'asc' },
    });
    expect(msgs).toHaveLength(antes.length);
    expect(msgs[0].telefone).toMatch(/^removido-[0-9a-f]{8}$/);
    expect(msgs[0]).toMatchObject({ status: 'cancelado', nome: 'Dados removidos (LGPD)', variaveis: [], resposta: null, chaveDuplicata: null });
    expect(msgs[1]).toMatchObject({ status: 'lido', nome: 'Dados removidos (LGPD)', variaveis: [], resposta: null, conversaChatwoot: null });

    const logsRes = await get('/api/audit-logs', adminToken);
    expect(logsRes.statusCode).toBe(200);
    expect(logsRes.json().logs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ acao: 'cliente_removido_lgpd', alvo: `***${TEL_A.slice(-4)}` }),
      ])
    );
    const registroLgpd = logsRes.json().logs.filter((l: any) => l.acao === 'cliente_removido_lgpd');
    expect(JSON.stringify(registroLgpd)).not.toContain(TEL_A);
  });

  it('exclusão LGPD de quem pediu para sair mantém só o telefone bloqueado (lista de supressão)', async () => {
    const tel = '5511988000077';
    await prisma.contact.create({
      data: {
        telefone: tel,
        nome: 'Pediu Para Sair',
        email: 'sair@exemplo.com',
        documento: '123.456.789-00',
        observacoes: 'cliente vip',
        etiquetas: ['vip'],
        camposExtras: { quarto: '12' },
        optOut: true,
        optOutEm: new Date(),
        optOutMensagem: 'SAIR, sou o Fulano',
        reservas: { create: { id: 'res-lgpd-optout', nomePassageiro: 'Pediu Para Sair', inicio: new Date('2026-12-01') } },
      },
    });

    const res = await app.inject({ method: 'DELETE', url: `/api/contacts/${tel}`, headers: as(adminToken) });
    expect(res.json()).toEqual({ ok: true, optOutMantido: true });

    const restante = await prisma.contact.findUnique({ where: { telefone: tel } });
    expect(restante).toMatchObject({
      telefone: tel,
      optOut: true,
      nome: null,
      email: null,
      documento: null,
      observacoes: null,
      optOutMensagem: null,
      etiquetas: [],
      camposExtras: {},
    });
    expect(await prisma.reserva.count({ where: { telefone: tel } })).toBe(0);
  });
});
