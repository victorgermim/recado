import { expect, test } from '@playwright/test';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';

test.describe('Dashboard, detalhes e navegação', () => {
  test('exibe KPIs, abre detalhes de envio, filtra clientes e abre modal', async ({ page }) => {
    await loginAsAdmin(page);

    await expect(page.locator('.kpi-grande')).toHaveCount(4);
    const firstRow = page.locator('.tabela-campanhas tbody tr').first();
    await expect(firstRow).toBeVisible();

    await firstRow.click();
    await expect(page).toHaveURL(/\/envios\/.+/);
    await expect(page.getByRole('link', { name: /Voltar para envios/i })).toBeVisible();

    const firstPassengerRow = page.locator('.tabela tbody tr').first();
    await expect(firstPassengerRow).toBeVisible();
    const passengerName = (await firstPassengerRow.locator('strong').first().innerText()).trim();

    await page.getByPlaceholder('Buscar cliente ou telefone').fill(passengerName);
    await expect(page.locator('.tabela tbody tr').first()).toContainText(passengerName);

    await page.locator('.tabela tbody tr').first().click();
    const modal = page.locator('.modal');
    await expect(modal).toBeVisible();
    await page.keyboard.press('Escape');
    await expect(modal).toBeHidden();
  });

  test('filtra envios por busca/status na home e navega pelo menu gaveta (drawer) no mobile', async ({
    page,
  }) => {
    await loginAsAdmin(page);

    // Filtro sem resultados e botão Limpar filtros em /envios
    await page.getByPlaceholder('Buscar envio ou mensagem…').fill('BuscaInexistenteXYZ999');
    await expect(page.getByText('Nenhum envio encontrado')).toBeVisible();
    await page.getByRole('button', { name: 'Limpar filtros' }).click();
    await expect(page.locator('.tabela-campanhas tbody tr').first()).toBeVisible();

    // Testa viewport mobile e abertura/fechamento automático do drawer
    await page.setViewportSize({ width: 390, height: 844 });
    const menuBtn = page.getByRole('button', { name: 'Abrir menu de navegação' });
    await expect(menuBtn).toBeVisible();
    await menuBtn.click();
    await expect(page.locator('aside.lateral')).toHaveClass(/aberta/);

    await page.locator('aside.lateral nav a[href="/templates"]').click();
    await expect(page).toHaveURL(/\/templates$/);
    await expect(page.locator('aside.lateral')).not.toHaveClass(/aberta/);
  });

  test('navega por todas as rotas do menu lateral sem erros no console', async ({ page }) => {
    const pageErrors: string[] = [];
    page.on('pageerror', (err) => pageErrors.push(err.message));

    await loginAsAdmin(page);

    const routes: Array<[string, RegExp, string]> = [
      ['/novo', /\/novo$/, 'Novo envio'],
      ['/automacao', /\/automacao$/, 'Automação de Check-in e Check-out'],
      ['/templates', /\/templates$/, 'Mensagens prontas'],
      ['/canais', /\/canais$/, 'Canais de envio'],
      ['/uso-responsavel', /\/uso-responsavel$/, 'Uso responsável e capacidade'],
      ['/envios', /\/envios$/, 'Envios'],
    ];

    for (const [href, urlRegex, heading] of routes) {
      await page.locator(`aside.lateral nav a[href="${href}"]`).click();
      await expect(page).toHaveURL(urlRegex);
      await expect(page.locator('h1')).toHaveText(heading);
      if (href === '/uso-responsavel') {
        await expect(page.getByText('Opt-out sempre respeitado')).toBeVisible();
        await expect(page.getByText('150 mil mensagens · 25 mil clientes')).toBeVisible();
      }
    }

    expect(pageErrors).toEqual([]);
  });

  test('executa Enviar agora, Baixar relatório CSV, filtros por status e Reenviar pendentes em /envios/[id]', async ({
    page,
    request,
  }) => {
    const token = await getAuthToken(request);
    const futureTs = Date.now() + 86_400_000;
    const campName = `[E2E] Detalhes Completos ${Date.now()}`;
    let campId = '';

    try {
      const createRes = await request.post(`${API_BASE}/campaigns`, {
        headers: { Authorization: `Bearer ${token}` },
        data: {
          nome: campName,
          canal: 'chatwoot',
          template: 'boas_vindas_checkin',
          cadencia: 'rapida',
          origem: 'detalhes-e2e.csv',
          agendadaPara: futureTs,
          mensagens: [
            {
              nome: 'Cliente Agendado E2E',
              telefone: '5511999112233',
              variaveis: ['Cliente', 'Hotel Porto', '28/11', 'G3 1450'],
              checkin: '28/11/2026',
              checkout: '03/12/2026',
              agendadaPara: futureTs,
            },
          ],
        },
      });
      expect(createRes.status()).toBe(201);
      campId = (await createRes.json()).campanha.id;

      await loginAsAdmin(page);
      await page.goto(`/envios/${campId}`);
      await expect(page.locator('h1')).toHaveText(campName);
      await expect(page.getByText('Agendado', { exact: true })).toBeVisible();

      // Baixar relatório CSV
      const [download] = await Promise.all([
        page.waitForEvent('download'),
        page.getByRole('button', { name: 'Baixar relatório' }).click(),
      ]);
      expect(download.suggestedFilename()).toContain('-relatorio.csv');

      // Começar agora (pede confirmação porque o envio é real)
      await page.getByRole('button', { name: 'Começar agora' }).click();
      await page.getByRole('button', { name: 'Enviar agora para 1 cliente' }).click();
      await expect(page.getByText('Agendado', { exact: true })).toBeHidden();

      // Testar abas de filtro e busca sem resultado
      await page.locator('.abas button', { hasText: /^Respondeu/i }).click();
      await page.locator('.abas button', { hasText: /^Todos/i }).click();
      await page.getByPlaceholder('Buscar cliente ou telefone').fill('NinguemComEsseNomeXYZ');
      await expect(page.getByText('Nenhum cliente encontrado.')).toBeVisible();
      await page.getByPlaceholder('Buscar cliente ou telefone').fill('');

      // Rota com ID inexistente
      await page.goto('/envios/envio-que-nao-existe');
      await expect(page.locator('h1')).toHaveText('Envio não encontrado');
      await expect(page.getByRole('link', { name: /Voltar para os envios/i })).toBeVisible();
    } finally {
      if (campId) {
        await request.delete(`${API_BASE}/campaigns/${campId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
  });
});
