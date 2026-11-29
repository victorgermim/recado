/**
 * Tira os prints do README (docs/img) com o Playwright do projeto, contra a demo rodando
 * (API em :3333 e painel em :3000, com DEMO_MODE e o canal mock).
 *
 *   node scripts/prints.mjs            # PNGs
 *   node scripts/prints.mjs --video    # também grava o fluxo do "Novo envio" (webm em docs/img/video)
 *
 * Restaura os dados de demonstração antes de começar: não rode contra um banco com dados reais.
 */
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from '@playwright/test';

const WEB = process.env.PRINTS_WEB_URL || 'http://localhost:3000';
const API = process.env.PRINTS_API_URL || 'http://localhost:3333/api';
const OUT = path.resolve('docs/img');
const VIDEO = process.argv.includes('--video');
const viewport = { width: 1440, height: 900 };

fs.mkdirSync(OUT, { recursive: true });

async function apiLogin() {
  const res = await fetch(`${API}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'demo@exemplo.com', password: 'recado-demo' }),
  });
  if (!res.ok) throw new Error(`login falhou: ${res.status}`);
  return (await res.json()).token;
}

async function api(token, method, url, body) {
  const res = await fetch(`${API}${url}`, {
    method,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${url}: ${res.status} ${await res.text()}`);
  return res.json();
}

async function login(page) {
  await page.goto(`${WEB}/login`);
  await page.getByLabel('E-mail da equipe').fill('demo@exemplo.com');
  await page.getByLabel('Senha').fill('recado-demo');
  await page.getByRole('button', { name: /Entrar no/ }).click();
  await page.waitForURL(/\/envios$/);
  await page.waitForTimeout(2800); // splash
}

const token = await apiLogin();
await api(token, 'POST', '/demo/reset', {});

// Um envio "ao vivo" pelo canal mock, para o painel mostrar a fila andando.
const agora = Date.now();
await api(token, 'POST', '/campaigns', {
  nome: 'Lembrete de check-in · chegadas de hoje',
  template: 'boas_vindas_checkin',
  cadencia: 'rapida',
  mensagens: Array.from({ length: 40 }, (_, i) => ({
    nome: ['Ana Exemplo', 'Bruno Fictício', 'Carla Teste', 'Diego Modelo'][i % 4],
    telefone: `551190000${String(900 + i).padStart(4, '0')}`,
    variaveis: [['Ana', 'Bruno', 'Carla', 'Diego'][i % 4], 'Pousada Exemplo', 'hoje'],
    agendadaPara: agora,
  })),
});

const browser = await chromium.launch();
const context = await browser.newContext({
  viewport,
  locale: 'pt-BR',
  timezoneId: 'America/Sao_Paulo',
  ...(VIDEO ? { recordVideo: { dir: path.join(OUT, 'video'), size: viewport } } : {}),
});
const page = await context.newPage();
await login(page);

// Dá tempo de o worker enviar algumas mensagens pelo mock.
await page.waitForTimeout(VIDEO ? 4000 : 15000);
await page.reload();
await page.waitForTimeout(3800);
await page.screenshot({ path: path.join(OUT, '01-dashboard.png') });

await page.goto(`${WEB}/novo`);
await page.waitForTimeout(3800);
await page.getByRole('button', { name: /Carregar lista de exemplo/i }).click();
await page.getByText('Conferir clientes').waitFor();
await page.waitForTimeout(800);
await page.screenshot({ path: path.join(OUT, '02-novo-envio-conferencia.png') });
await page.getByRole('button', { name: 'Continuar →' }).click();
await page.waitForTimeout(3800);
await page.screenshot({ path: path.join(OUT, '03-novo-envio-jornada.png') });

await page.goto(`${WEB}/clientes`);
await page.waitForTimeout(3800);
await page.screenshot({ path: path.join(OUT, '04-clientes.png') });

await page.goto(`${WEB}/uso-responsavel`);
await page.waitForTimeout(3800);
await page.screenshot({ path: path.join(OUT, '05-uso-responsavel.png'), fullPage: true });

await page.goto(`${WEB}/canais`);
await page.waitForTimeout(3800);
await page.screenshot({ path: path.join(OUT, '06-canais.png') });

await context.close();
await browser.close();
console.log(`Prints em ${OUT}`);
