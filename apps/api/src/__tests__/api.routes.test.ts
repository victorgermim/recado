import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import jwt from 'jsonwebtoken';
import * as XLSX from 'xlsx';
import { buildApp } from '../app.js';
import { env } from '../config/env.js';
import { prisma } from '../config/prisma.js';
import { parseWorkbookInWorker } from '../routes/uploads.routes.js';
import { ensureBaseUserAndConfigs } from '../services/demo.service.js';
import { criarUsuarioNoBanco } from './helpers/usuarios.js';

function buildMultipartBufferPayload(
  filename: string,
  mimeType: string,
  content: Buffer | string
) {
  const boundary = '----RecadoTestBoundary11999';
  const head = Buffer.from(
    [
      `--${boundary}`,
      `Content-Disposition: form-data; name="file"; filename="${filename}"`,
      `Content-Type: ${mimeType}`,
      '',
      '',
    ].join('\r\n'),
    'utf-8'
  );
  const body = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf-8');
  const tail = Buffer.from(`\r\n--${boundary}--\r\n`, 'utf-8');

  return {
    payload: Buffer.concat([head, body, tail]),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

describe('Recado API (integração HTTP)', () => {
  let app: FastifyInstance;
  let token = '';
  let adminUserId = '';
  const createdTemplates: string[] = [];
  const createdCampaigns: string[] = [];
  const createdUsers: string[] = [];

  beforeAll(async () => {
    expect(env.databaseUrl).toContain('recado_test');

    await prisma.$connect();
    await ensureBaseUserAndConfigs();
    app = await buildApp({ logger: false });
    await app.ready();

    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: {
        email: 'demo@exemplo.com',
        password: 'recado-demo',
      },
    });
    expect(res.statusCode).toBe(200);
    token = res.json().token;
    adminUserId = res.json().user.id;
  });

  afterAll(async () => {
    for (const id of createdCampaigns) {
      await prisma.campaign.deleteMany({ where: { id } });
    }
    for (const nome of createdTemplates) {
      await prisma.template.deleteMany({ where: { nome } });
    }
    for (const id of createdUsers) {
      await prisma.user.deleteMany({ where: { id } });
    }
    await app?.close();
    await prisma.$disconnect();
  });

  it('GET /api/health responde ok', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/health' });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.status).toBe('ok');
    expect(body.service).toBe('recado-api');
  });

  it('parseWorkbookInWorker processa fora da thread principal e respeita timeout', async () => {
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['A'], ['1'], ['2'], ['3']]), 'S');
    const buf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;
    const rows = await parseWorkbookInWorker(buf, 2);
    expect(rows).toEqual([['A'], ['1']]);
    await expect(parseWorkbookInWorker(buf, 10, 1)).rejects.toThrow('Tempo limite');
  });

  it('valida autenticação: login inválido, JWT malformado/expirado e /api/auth/me', async () => {
    const badFormat = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'invalido', password: '12' },
    });
    expect(badFormat.statusCode).toBe(400);

    const wrongPass = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'demo@exemplo.com', password: 'senha-errada' },
    });
    expect(wrongPass.statusCode).toBe(401);

    const unknownUser = await app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'naoexiste@exemplo.com', password: 'recado-demo' },
    });
    expect(unknownUser.statusCode).toBe(401);

    const noAuth = await app.inject({ method: 'GET', url: '/api/auth/me' });
    expect(noAuth.statusCode).toBe(401);

    const basicAuth = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Basic dXNlcjpwYXNz' },
    });
    expect(basicAuth.statusCode).toBe(401);

    const badJwt = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: 'Bearer jwt.totalmente.invalido' },
    });
    expect(badJwt.statusCode).toBe(401);

    const expiredJwt = jwt.sign(
      { userId: adminUserId, email: 'demo@exemplo.com', name: 'Equipe', role: 'admin' },
      env.jwtSecret,
      { expiresIn: -10 }
    );
    const expiredRes = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${expiredJwt}` },
    });
    expect(expiredRes.statusCode).toBe(401);

    const me = await app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(me.statusCode).toBe(200);
    expect(me.json().user.email).toBe('demo@exemplo.com');
  });

  it('executa CRUD completo em /api/templates e valida entrada inválida', async () => {
    const invalidRes = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: { titulo: 'A', corpo: 'ok' },
    });
    expect(invalidRes.statusCode).toBe(400);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listRes.statusCode).toBe(200);
    expect(Array.isArray(listRes.json().templates)).toBe(true);

    const createRes = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titulo: 'Teste Integração Transfer',
        categoria: 'OPERACIONAL',
        canal: 'chatwoot',
        corpo: 'Olá {{1}}, transfer confirmado no {{2}}.',
        variaveis: ['nome', 'unidade'],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const createdNome = createRes.json().template.nome as string;
    createdTemplates.push(createdNome);

    const patchRes = await app.inject({
      method: 'PATCH',
      url: `/api/templates/${createdNome}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { titulo: 'Teste Integração Transfer Atualizado' },
    });
    expect(patchRes.statusCode).toBe(200);
    expect(patchRes.json().template.titulo).toBe('Teste Integração Transfer Atualizado');

    const patchInvalid = await app.inject({
      method: 'PATCH',
      url: `/api/templates/${createdNome}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { titulo: 'X' },
    });
    expect(patchInvalid.statusCode).toBe(400);

    const patchMissing = await app.inject({
      method: 'PATCH',
      url: '/api/templates/nao_existe_123',
      headers: { authorization: `Bearer ${token}` },
      payload: { titulo: 'Novo Título' },
    });
    expect(patchMissing.statusCode).toBe(404);

    const metaRes = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titulo: 'Template Meta Oficial',
        categoria: 'UTILITY',
        canal: 'meta',
        corpo: 'Olá {{1}}, aviso oficial.',
        variaveis: ['nome'],
      },
    });
    expect(metaRes.statusCode).toBe(201);
    expect(metaRes.json().template.status).toBe('APPROVED');
    createdTemplates.push(metaRes.json().template.nome);

    // Template com título apenas de pontuação -> fallback slug 'mensagem'
    const symbolTpl = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titulo: '!!',
        categoria: 'OPERACIONAL',
        canal: 'chatwoot',
        corpo: 'Texto válido',
        variaveis: [],
      },
    });
    expect(symbolTpl.statusCode).toBe(201);
    expect(symbolTpl.json().template.nome).toMatch(/^cw_mensagem_\d{4}$/);
    createdTemplates.push(symbolTpl.json().template.nome);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/templates/${createdNome}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true });

    const delMissing = await app.inject({
      method: 'DELETE',
      url: `/api/templates/${createdNome}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delMissing.statusCode).toBe(404);
  });

  it('lista, valida erro e atualiza regra em /api/automations restaurando o estado original', async () => {
    const getRes = await app.inject({
      method: 'GET',
      url: '/api/automations',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(getRes.statusCode).toBe(200);
    const original = getRes.json().regras.find((r: any) => r.id === 'boas_vindas');
    expect(original).toBeTruthy();

    const invalidPatch = await app.inject({
      method: 'PATCH',
      url: '/api/automations/boas_vindas',
      headers: { authorization: `Bearer ${token}` },
      payload: { dias: -1 },
    });
    expect(invalidPatch.statusCode).toBe(400);

    const missingPatch = await app.inject({
      method: 'PATCH',
      url: '/api/automations/nao_existe',
      headers: { authorization: `Bearer ${token}` },
      payload: { dias: 2 },
    });
    expect(missingPatch.statusCode).toBe(404);

    try {
      const nextDays = original.dias === 2 ? 3 : 2;
      const patchRes = await app.inject({
        method: 'PATCH',
        url: '/api/automations/boas_vindas',
        headers: { authorization: `Bearer ${token}` },
        payload: { dias: nextDays },
      });
      expect(patchRes.statusCode).toBe(200);
      expect(patchRes.json().regra.dias).toBe(nextDays);
    } finally {
      await app.inject({
        method: 'PATCH',
        url: '/api/automations/boas_vindas',
        headers: { authorization: `Bearer ${token}` },
        payload: { dias: original.dias },
      });
    }
  });

  it('processa CSV e XLSX binário em /api/uploads/parse e rejeita planilha sem linhas', async () => {
    const validCsv = buildMultipartBufferPayload(
      'clientes.csv',
      'text/csv',
      'Nome;WhatsApp;Unidade;Início\r\nMariana Costa;(11) 90000-2100;Clínica Exemplo;28/11/2026\r\n'
    );
    const okCsvRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': validCsv.contentType,
      },
      payload: validCsv.payload,
    });
    expect(okCsvRes.statusCode).toBe(200);
    expect(okCsvRes.json().resumo).toEqual({ total: 1, validos: 1, erros: 0 });

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Cliente', 'Celular', 'Unidade'],
      ['Fernanda Lima', '(11) 90000-0103', 'Academia Modelo'],
      ['Sem Telefone', '', 'Academia Modelo'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Clientes');
    const xlsxBuf = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    const validXlsx = buildMultipartBufferPayload(
      'clientes.xlsx',
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      xlsxBuf
    );
    const okXlsxRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': validXlsx.contentType,
      },
      payload: validXlsx.payload,
    });
    expect(okXlsxRes.statusCode).toBe(200);
    expect(okXlsxRes.json().colunas).toEqual(['Cliente', 'Celular', 'Unidade']);
    expect(okXlsxRes.json().mapeamento.nome).toBe('Cliente');
    expect(okXlsxRes.json().mapeamento.telefone).toBe('Celular');
    expect(okXlsxRes.json().resumo).toEqual({ total: 2, validos: 1, erros: 1 });

    const invalid = buildMultipartBufferPayload('vazio.csv', 'text/csv', 'Nome;WhatsApp\r\n');
    const errRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': invalid.contentType,
      },
      payload: invalid.payload,
    });
    expect(errRes.statusCode).toBe(400);

    // CSV em latin1 com vírgula e aspas escapadas
    const latinCsv = Buffer.from(
      'Nome,Unidade,WhatsApp\n"Jo\xe3o ""Guia""","Esta\xe7\xe3o, Porto",11999887766',
      'latin1'
    );
    const latinPayload = buildMultipartBufferPayload('latin1.csv', 'text/csv', latinCsv);
    const latinRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': latinPayload.contentType,
      },
      payload: latinPayload.payload,
    });
    expect(latinRes.statusCode).toBe(200);
    expect(latinRes.json().linhas[0]).toEqual({
      Nome: 'João "Guia"',
      Unidade: 'Estação, Porto',
      WhatsApp: '11999887766',
    });

    // Sem arquivo no multipart -> 400
    const noFileRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': 'multipart/form-data; boundary=----EmptyBoundary',
      },
      payload: Buffer.from('------EmptyBoundary--\r\n', 'utf-8'),
    });
    expect(noFileRes.statusCode).toBe(400);

    // XLSX/XLS corrompido (assinatura OLE2/CFB truncada força exceção imediata no XLSX.read) -> 400
    const badXlsx = buildMultipartBufferPayload(
      'corrompido.xls',
      'application/vnd.ms-excel',
      Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00])
    );
    const badXlsxRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': badXlsx.contentType,
      },
      payload: badXlsx.payload,
    });
    expect(badXlsxRes.statusCode).toBe(400);

    // TXT separado por tabulação também é lido como planilha
    const tsvPayload = buildMultipartBufferPayload('lista.txt', 'text/plain', ['Nome', 'Telefone'].join('\t') + '\r\n' + ['Ana Exemplo', '5511900000001'].join('\t'));
    const tsvRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: { authorization: `Bearer ${token}`, 'content-type': tsvPayload.contentType },
      payload: tsvPayload.payload,
    });
    expect(tsvRes.statusCode).toBe(200);
    expect(tsvRes.json().resumo).toEqual({ total: 1, validos: 1, erros: 0 });

    // CSV sem filename, coluna sem cabeçalho e faltando coluna de nome ou telefone + XLSX com célula nula
    const namelessCsv = buildMultipartBufferPayload(
      '',
      'text/csv',
      ';WhatsApp\r\nDadoExtra;11999112233\r\nApenasUmaColuna\r\n'
    );
    const namelessRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': namelessCsv.contentType,
      },
      payload: namelessCsv.payload,
    });
    expect(namelessRes.statusCode).toBe(200);
    expect(namelessRes.json().arquivo).toBe('planilha.csv');
    expect(namelessRes.json().colunas[0]).toBe('Coluna 1');
    expect(namelessRes.json().resumo.erros).toBe(2);

    const phonelessCsv = buildMultipartBufferPayload('so-nome.csv', 'text/csv', 'Nome;Unidade\r\nAna;Fenix\r\n');
    const phonelessRes = await app.inject({
      method: 'POST',
      url: '/api/uploads/parse',
      headers: {
        authorization: `Bearer ${token}`,
        'content-type': phonelessCsv.contentType,
      },
      payload: phonelessCsv.payload,
    });
    expect(phonelessRes.statusCode).toBe(200);
    expect(phonelessRes.json().resumo).toEqual({ total: 1, validos: 0, erros: 1 });
  });

  it('valida o canal: rejeita URL inválida em /chatwoot/test, liga o mock e desliga o canal', async () => {
    const statusRes = await app.inject({
      method: 'GET',
      url: '/api/whatsapp/status',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(statusRes.statusCode).toBe(200);
    expect(JSON.stringify(statusRes.json()).toLowerCase()).not.toContain('evolution');

    const invalidTest = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/chatwoot/test',
      headers: { authorization: `Bearer ${token}` },
      payload: { url: 'nao-e-url', accountId: '1', inboxId: '6' },
    });
    expect(invalidTest.statusCode).toBe(400);

    const simRes = await app.inject({
      method: 'POST',
      url: '/api/whatsapp/mock',
      headers: { authorization: `Bearer ${token}` },
      payload: { cadenciaPadrao: 'segura' },
    });
    expect(simRes.statusCode).toBe(200);
    expect(simRes.json().canal.provider).toBe('mock');

    // Template com título apenas de pontuação -> fallback slug 'mensagem'
    const symbolTpl = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titulo: '!!',
        categoria: 'OPERACIONAL',
        canal: 'chatwoot',
        corpo: 'Texto válido',
        variaveis: [],
      },
    });
    expect(symbolTpl.statusCode).toBe(201);
    expect(symbolTpl.json().template.nome).toMatch(/^cw_mensagem_\d{4}$/);
    createdTemplates.push(symbolTpl.json().template.nome);

    const delRes = await app.inject({
      method: 'DELETE',
      url: '/api/whatsapp/canal',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true });
  });

  it('executa start-now, retry-failed seletivo e exportação CSV em /api/campaigns', async () => {
    const badCamp = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { authorization: `Bearer ${token}` },
      payload: { nome: 'Vazia', template: 'boas_vindas_inicio', mensagens: [] },
    });
    expect(badCamp.statusCode).toBe(400);

    const futureTs = Date.now() + 3_600_000;
    const createRes = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        nome: 'Teste StartNow e Retry',
        canal: 'chatwoot',
        template: 'boas_vindas_inicio',
        cadencia: 'segura',
        origem: 'teste-integracao.csv',
        agendadaPara: futureTs,
        mensagens: [
          {
            nome: 'Lucas Transitório',
            telefone: '5511999887766',
            variaveis: ['Lucas', 'Clínica Exemplo', '14:00'],
            agendadaPara: futureTs,
          },
          {
            nome: 'Paulo Sem WhatsApp',
            telefone: '5511999880000',
            variaveis: ['Paulo', 'Academia Modelo', '15:00'],
            agendadaPara: futureTs,
          },
        ],
      },
    });
    expect(createRes.statusCode).toBe(201);
    const campId = createRes.json().campanha.id as string;
    createdCampaigns.push(campId);

    // start-now limpa agendadaPara da campanha e das mensagens
    const startNowRes = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campId}/start-now`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(startNowRes.statusCode).toBe(200);
    expect(startNowRes.json().campanha.agendadaPara).toBeUndefined();
    expect(startNowRes.json().campanha.stats.total).toBe(2);
    const afterStart = await prisma.campaignMessage.findMany({ where: { campaignId: campId } });
    expect(afterStart.every((m) => m.agendadaPara === null)).toBe(true);

    // Aguarda eventual envio assíncrono enviado pelo start-now em modo demo finalizar
    await new Promise((resolve) => setTimeout(resolve, 100));

    // Simula 1 erro transitório (502) e 1 permanente (131026) no banco
    await prisma.campaignMessage.update({
      where: { id: `${campId}-0000` },
      data: { status: 'falhou', erroCodigo: 502, erroMotivo: 'Timeout Chatwoot' },
    });
    await prisma.campaignMessage.update({
      where: { id: `${campId}-0001` },
      data: { status: 'falhou', erroCodigo: 131026, erroMotivo: null },
    });

    const retryRes = await app.inject({
      method: 'POST',
      url: `/api/campaigns/${campId}/retry-failed`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(retryRes.statusCode).toBe(200);
    expect(retryRes.json()).toEqual({ requeued: 1 });

    // Aguarda eventual processamento imediato em modo demo finalizar antes de checar e deletar
    await new Promise((resolve) => setTimeout(resolve, 100));

    const msgsAfterRetry = await prisma.campaignMessage.findMany({
      where: { campaignId: campId },
      orderBy: { id: 'asc' },
    });
    expect(['na_fila', 'enviado']).toContain(msgsAfterRetry[0].status);
    expect(msgsAfterRetry[0].erroCodigo).toBeNull();
    expect(msgsAfterRetry[1].status).toBe('falhou');
    expect(msgsAfterRetry[1].erroCodigo).toBe(131026);

    await prisma.campaignMessage.update({
      where: { id: `${campId}-0000` },
      data: { status: 'status_custom' },
    });

    const csvRes = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campId}/report.csv`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(csvRes.statusCode).toBe(200);
    expect(csvRes.headers['content-type']).toContain('text/csv');
    expect(csvRes.body).toContain('Lucas Transitório');
    expect(csvRes.body).toContain('status_custom');

    // GET list, GET by id, batch POST e 404s
    const listCampRes = await app.inject({
      method: 'GET',
      url: '/api/campaigns',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listCampRes.statusCode).toBe(200);
    expect(listCampRes.json().campanhas.some((c: any) => c.id === campId)).toBe(true);

    const getOneRes = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${campId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(getOneRes.statusCode).toBe(200);
    expect(getOneRes.json().campanha.id).toBe(campId);

    // Report CSV com mensagem agendadaPara
    const schedCampRes = await app.inject({
      method: 'POST',
      url: '/api/campaigns',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        campaigns: [
          {
            nome: 'Lote Agendado',
            canal: 'chatwoot',
            template: 'boas_vindas_inicio',
            agendadaPara: futureTs,
            mensagens: [
              {
                nome: 'Pax Agendado',
                telefone: '5511999776655',
                variaveis: ['Pax'],
                agendadaPara: futureTs,
              },
            ],
          },
        ],
      },
    });
    expect(schedCampRes.statusCode).toBe(201);
    const schedId = schedCampRes.json().campanha.id as string;
    createdCampaigns.push(schedId);

    const schedCsv = await app.inject({
      method: 'GET',
      url: `/api/campaigns/${schedId}/report.csv`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(schedCsv.statusCode).toBe(200);
    expect(schedCsv.body).toContain('Pax Agendado');

    // 404s em campaigns e report.csv
    for (const [method, url] of [
      ['GET', '/api/campaigns/nao-existe'],
      ['POST', '/api/campaigns/nao-existe/start-now'],
      ['POST', '/api/campaigns/nao-existe/retry-failed'],
      ['DELETE', '/api/campaigns/nao-existe'],
      ['GET', '/api/campaigns/nao-existe/report.csv'],
    ] as const) {
      const r = await app.inject({
        method,
        url,
        headers: { authorization: `Bearer ${token}` },
      });
      expect(r.statusCode).toBe(404);
    }

    // Template com título apenas de pontuação -> fallback slug 'mensagem'
    const symbolTpl = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titulo: '!!',
        categoria: 'OPERACIONAL',
        canal: 'chatwoot',
        corpo: 'Texto válido',
        variaveis: [],
      },
    });
    expect(symbolTpl.statusCode).toBe(201);
    expect(symbolTpl.json().template.nome).toMatch(/^cw_mensagem_\d{4}$/);
    createdTemplates.push(symbolTpl.json().template.nome);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/campaigns/${campId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(200);

    // POST /api/demo/reset
    const resetRes = await app.inject({
      method: 'POST',
      url: '/api/demo/reset',
      headers: { authorization: `Bearer ${token}` },
      payload: {},
    });
    expect(resetRes.statusCode).toBe(200);
    expect(resetRes.json()).toEqual({ ok: true });
  });

  it('atualiza status no MySQL via webhooks do Chatwoot, preserva respondido e valida secret', async () => {
    const campId = `cw-wh-${Date.now()}`;
    createdCampaigns.push(campId);

    await prisma.campaign.create({
      data: {
        id: campId,
        nome: 'Campanha Webhook',
        canal: 'chatwoot',
        templateNome: 'boas_vindas_inicio',
        mensagens: {
          create: [
            {
              id: `${campId}-0001`,
              nome: 'Mariana Webhook',
              telefone: '5511999112233',
              variaveis: ['Mariana', 'Unidade', '14:00'],
              status: 'enviado',
              wamid: 'cw-501-9001',
              conversaChatwoot: 501,
            },
            {
              id: `${campId}-0002`,
              nome: 'Fallback Telefone',
              telefone: '5511988445566',
              variaveis: ['Fallback', 'Unidade', '15:00'],
              status: 'entregue',
              wamid: 'cw-502-9002',
              conversaChatwoot: 502,
            },
          ],
        },
      },
    });

    // message_updated: delivered -> read
    await app.inject({
      method: 'POST',
      url: '/api/webhooks/chatwoot',
      payload: { event: 'message_updated', id: 9001, status: 'delivered', conversation: { id: 501 } },
    });
    let msg1 = await prisma.campaignMessage.findUnique({ where: { id: `${campId}-0001` } });
    expect(msg1?.status).toBe('entregue');

    await app.inject({
      method: 'POST',
      url: '/api/webhooks/chatwoot',
      payload: { event: 'message_updated', id: 9001, status: 'read', conversation: { id: 501 } },
    });
    msg1 = await prisma.campaignMessage.findUnique({ where: { id: `${campId}-0001` } });
    expect(msg1?.status).toBe('lido');

    // message_created incoming por conversaChatwoot
    await app.inject({
      method: 'POST',
      url: '/api/webhooks/chatwoot',
      payload: {
        event: 'message_created',
        message_type: 'incoming',
        content: 'Chegaremos às 14h!',
        conversation: { id: 501 },
      },
    });
    msg1 = await prisma.campaignMessage.findUnique({ where: { id: `${campId}-0001` } });
    expect(msg1?.status).toBe('respondido');
    expect(msg1?.resposta).toBe('Chegaremos às 14h!');

    // Regressão: message_updated tardio não pode sobrescrever status 'respondido'
    await app.inject({
      method: 'POST',
      url: '/api/webhooks/chatwoot',
      payload: { event: 'message_updated', id: 9001, status: 'read', conversation: { id: 501 } },
    });
    msg1 = await prisma.campaignMessage.findUnique({ where: { id: `${campId}-0001` } });
    expect(msg1?.status).toBe('respondido');

    // Fallback por últimos 8 dígitos do telefone quando conversation.id está ausente
    await app.inject({
      method: 'POST',
      url: '/api/webhooks/chatwoot',
      payload: {
        event: 'message_created',
        message_type: 'incoming',
        content: 'Confirmado via telefone',
        sender: { phone_number: '+55 (11) 98844-5566' },
      },
    });
    const msg2 = await prisma.campaignMessage.findUnique({ where: { id: `${campId}-0002` } });
    expect(msg2?.status).toBe('respondido');
    expect(msg2?.resposta).toBe('Confirmado via telefone');

    // Validação de secret
    const prevSecret = env.chatwootWebhookSecret;
    env.chatwootWebhookSecret = 'segredo-e2e';
    try {
      const unauth = await app.inject({
        method: 'POST',
        url: '/api/webhooks/chatwoot',
        payload: { event: 'conversation_status_changed' },
      });
      expect(unauth.statusCode).toBe(401);

      const authOk = await app.inject({
        method: 'POST',
        url: '/api/webhooks/chatwoot',
        headers: { 'x-chatwoot-secret': 'segredo-e2e' },
        payload: { event: 'conversation_status_changed' },
      });
      expect(authOk.statusCode).toBe(200);
      expect(authOk.json()).toEqual({ ignored: true });

      // Segredo também aceito como Bearer (sem ir para a URL/log de acesso)
      const bearerOk = await app.inject({
        method: 'POST',
        url: '/api/webhooks/chatwoot',
        headers: { authorization: 'Bearer segredo-e2e' },
        payload: { event: 'conversation_status_changed' },
      });
      expect(bearerOk.statusCode).toBe(200);
      const bearerRuim = await app.inject({
        method: 'POST',
        url: '/api/webhooks/chatwoot',
        headers: { authorization: 'Basic segredo-e2e' },
        payload: { event: 'conversation_status_changed' },
      });
      expect(bearerRuim.statusCode).toBe(401);
    } finally {
      env.chatwootWebhookSecret = prevSecret;
    }
  });

  it('/api/users só lista e remove (sem cadastro nem reset por HTTP), impede auto-remoção', async () => {
    const selfDelete = await app.inject({
      method: 'DELETE',
      url: `/api/users/${adminUserId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(selfDelete.statusCode).toBe(400);

    const listUsersRes = await app.inject({
      method: 'GET',
      url: '/api/users',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(listUsersRes.statusCode).toBe(200);
    expect(listUsersRes.json().users.length).toBeGreaterThan(0);
    expect(listUsersRes.json().users[0]).not.toHaveProperty('passwordHash');
    expect(listUsersRes.json().users[0]).toHaveProperty('senhaDefinida', true);

    // Usuário só nasce pelo banco: as rotas de cadastro e de redefinir senha não existem.
    const semCadastro = await app.inject({
      method: 'POST',
      url: '/api/users',
      headers: { authorization: `Bearer ${token}` },
      payload: { name: 'Invasor', email: 'invasor@exemplo.com', password: 'senha-123456' },
    });
    expect(semCadastro.statusCode).toBe(404);
    const semReset = await app.inject({
      method: 'POST',
      url: `/api/users/${adminUserId}/password`,
      headers: { authorization: `Bearer ${token}` },
      payload: { novaSenha: 'outra-senha-123' },
    });
    expect(semReset.statusCode).toBe(404);

    const missingUserDel = await app.inject({
      method: 'DELETE',
      url: '/api/users/id-inexistente',
      headers: { authorization: `Bearer ${token}` },
    });
    expect(missingUserDel.statusCode).toBe(404);

    const email = `op.teste.${Date.now()}@exemplo.com`;
    const userId = (await criarUsuarioNoBanco({ name: 'Operador Integração', email })).id;
    createdUsers.push(userId);
    const listaComNovo = (
      await app.inject({ method: 'GET', url: '/api/users', headers: { authorization: `Bearer ${token}` } })
    ).json().users;
    // Criado pelo banco sem senha: aparece como aguardando o primeiro acesso.
    expect(listaComNovo.find((u: any) => u.id === userId)).toMatchObject({ senhaDefinida: false });

    // Template com título apenas de pontuação -> fallback slug 'mensagem'
    const symbolTpl = await app.inject({
      method: 'POST',
      url: '/api/templates',
      headers: { authorization: `Bearer ${token}` },
      payload: {
        titulo: '!!',
        categoria: 'OPERACIONAL',
        canal: 'chatwoot',
        corpo: 'Texto válido',
        variaveis: [],
      },
    });
    expect(symbolTpl.statusCode).toBe(201);
    expect(symbolTpl.json().template.nome).toMatch(/^cw_mensagem_\d{4}$/);
    createdTemplates.push(symbolTpl.json().template.nome);

    const delRes = await app.inject({
      method: 'DELETE',
      url: `/api/users/${userId}`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(delRes.statusCode).toBe(200);
    expect(delRes.json()).toEqual({ ok: true });
  });
});
