import { expect, test } from '@playwright/test';
import * as XLSX from 'xlsx';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';

test.describe('Wizard Novo Envio (4 etapas)', () => {
  test('carrega planilha de exemplo, configura envio avulso agendado e exclui campanha após validar detalhes', async ({
    page,
    request,
  }) => {
    const uniqueCampaignName = `[E2E] Envio Playwright ${Date.now()}`;
    const token = await getAuthToken(request);
    let createdCampaignId = '';

    await loginAsAdmin(page);
    await page.goto('/novo');

    try {
      await page.getByRole('button', { name: /Carregar lista de exemplo/i }).click();

      await expect(page.getByText('Conferir clientes')).toBeVisible();
      await expect(page.getByText('✓ Check-in e Check-out identificados')).toBeVisible();
      await page.getByRole('button', { name: 'Continuar →' }).click();

      await expect(page.getByText('Como deseja enviar?')).toBeVisible();
      await expect(
        page.locator('.modo-card', { hasText: 'Automático (Check-in e Check-out)' })
      ).toHaveClass(/ativo/);

      await page.locator('.modo-card', { hasText: 'Envio único (avulso)' }).click();
      await page.locator('.lista-tpl .tpl-opcao').first().click();
      await expect(page.locator('.celular .bolha')).toBeVisible();

      await page.getByRole('button', { name: 'Continuar →' }).click();

      await expect(page.getByText('Tudo pronto para enviar')).toBeVisible();
      await page
        .locator('label.campo', { hasText: 'Nome de identificação' })
        .locator('input')
        .fill(uniqueCampaignName);

      await page.locator('label', { hasText: 'Agendar horário' }).click();
      await page.locator('input[type="datetime-local"]').fill('2099-12-31T10:00');

      await page.getByRole('button', { name: /Agendar envio para/i }).click();

      await expect(page).toHaveURL(/\/envios\/c.+$/);
      createdCampaignId = page.url().split('/').pop() || '';
      await expect(page.locator('h1')).toHaveText(uniqueCampaignName);
      await expect(page.getByText('Agendado', { exact: true })).toBeVisible();
    } finally {
      if (createdCampaignId) {
        await request.delete(`${API_BASE}/campaigns/${createdCampaignId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
  });

  test('corrige erro inline, remove linha sem nome e confirma Jornada Automática (Check-in e Check-out)', async ({
    page,
    request,
  }) => {
    const listLabel = `Jornada E2E ${Date.now()}`;
    const token = await getAuthToken(request);

    await loginAsAdmin(page);
    await page.goto('/novo');

    try {
      await page.getByRole('button', { name: /Carregar lista de exemplo/i }).click();
      await expect(page.getByText('Conferir clientes')).toBeVisible();

      const readyCountBefore = Number(await page.locator('.kpi.ok b').innerText());

      // Filtra apenas linhas com erro/aviso
      await page.locator('.abas button', { hasText: /Precisam de atenção/i }).click();
      await expect(page.getByText('Mesmo telefone da linha 1')).toBeVisible();
      await expect(page.getByText('Telefone incompleto')).toBeVisible();
      await expect(page.getByText('Sem nome')).toBeVisible();

      // Corrige telefone de Heitor Fictício inline -> passa para pronto
      const heitorRow = page.locator('tbody tr.com-erro').filter({
        has: page.locator('input[value*="Heitor Fictício"]'),
      });
      await heitorRow.locator('input.cel-edit').nth(1).fill('(11) 90000-0108');
      await expect(page.locator('.kpi.ok b')).toHaveText(String(readyCountBefore + 1));

      // Remove a linha sem nome
      const namelessRow = page
        .locator('tbody tr.com-erro')
        .filter({ has: page.locator('input[placeholder="Nome"][value=""]') });
      await namelessRow.getByRole('button', { name: 'Remover' }).click();
      await expect(page.locator('.kpi b').last()).toHaveText('1');

      await page.getByRole('button', { name: 'Continuar →' }).click();

      // Modo Jornada Automática já vem selecionado
      await expect(
        page.locator('.modo-card', { hasText: 'Automático (Check-in e Check-out)' })
      ).toHaveClass(/ativo/);
      await page.locator('.modo-pill button', { hasText: 'Volte sempre' }).click();
      await expect(page.locator('.celular .bolha')).toBeVisible();

      await page.getByRole('button', { name: 'Continuar →' }).click();
      await expect(page.getByText('Confirmar agendamentos automáticos')).toBeVisible();

      await page
        .locator('label.campo', { hasText: 'Nome de identificação' })
        .locator('input')
        .fill(listLabel);

      // Prévia calculada no servidor: clientes, período dos envios e o que pede atenção.
      await expect(page.locator('.previa-total')).toContainText('envios');
      await page.getByRole('button', { name: /Confirmar e agendar/i }).click();
      await expect(page).toHaveURL(/\/envios\/c.+$/);

      const campRes = await request.get(`${API_BASE}/campaigns`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      expect(campRes.ok()).toBeTruthy();
      const { campanhas } = await campRes.json();
      const created = (campanhas as Array<{ id: string; nome: string; tipoAutomacao?: string }>).filter(
        (c) => c.nome.includes(listLabel)
      );
      // Uma lista = um envio, com boas-vindas e volte-sempre de cada cliente juntos.
      expect(created).toHaveLength(1);
      expect(created[0].tipoAutomacao).toBe('jornada');
    } finally {
      const campRes = await request.get(`${API_BASE}/campaigns`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (campRes.ok()) {
        const { campanhas } = await campRes.json();
        for (const c of campanhas as Array<{ id: string; nome: string }>) {
          if (c.nome.includes(listLabel)) {
            await request.delete(`${API_BASE}/campaigns/${c.id}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
          }
        }
      }
    }
  });

  test('processa upload real .xlsx e exibe erro ao subir CSV sem clientes', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/novo');

    const wb = XLSX.utils.book_new();
    const ws = XLSX.utils.aoa_to_sheet([
      ['Cliente', 'WhatsApp', 'Hotel', 'Check-in', 'Check-out'],
      ['Helena Teste XLSX', '(11) 90000-0114', 'Hotel Modelo', '10/12/2026', '15/12/2026'],
    ]);
    XLSX.utils.book_append_sheet(wb, ws, 'Lista');
    const xlsxBuffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' }) as Buffer;

    await page.locator('input[type="file"]').setInputFiles({
      name: 'grupo-e2e.xlsx',
      mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      buffer: xlsxBuffer,
    });

    await expect(page.getByText('Conferir clientes')).toBeVisible();
    await expect(page.getByText('grupo-e2e.xlsx')).toBeVisible();
    await expect(page.locator('.kpi.ok b')).toHaveText('1');

    // Volta e envia CSV inválido (apenas cabeçalho)
    await page.getByRole('button', { name: '← Voltar' }).click();
    await page.locator('input[type="file"]').setInputFiles({
      name: 'vazio.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from('Nome;WhatsApp\n', 'utf-8'),
    });

    await expect(page.locator('.erro-msg')).toContainText(/pelo menos um cliente/i);
  });

  test('faz remapeamento manual de colunas, edita texto customizado, troca cadência e envia imediatamente', async ({
    page,
    request,
  }) => {
    const uniqueName = `[E2E] Avulso Custom ${Date.now()}`;
    const token = await getAuthToken(request);
    let createdCampaignId = '';

    await loginAsAdmin(page);
    await page.goto('/novo');

    try {
      // Cabeçalhos não reconhecidos automaticamente e sem check-in/check-out
      const customCsv = 'Turista;Zap;Estadia\nCamila Souza;(11) 90000-0201;Pousada Exemplo\n';
      await page.locator('input[type="file"]').setInputFiles({
        name: 'cabecalhos-custom.csv',
        mimeType: 'text/csv',
        buffer: Buffer.from(customCsv, 'utf-8'),
      });

      await expect(page.getByText('Conferir clientes')).toBeVisible();
      await expect(page.getByText('Indique qual coluna é o nome e qual é o telefone.')).toBeVisible();

      // Mapeia manualmente Hotel (enquanto details está aberto), Nome e Telefone
      const hotelField = page.locator('label.mapa-item', { hasText: 'Hotel' });
      await hotelField.getByRole('combobox').click();
      await hotelField.locator('button[data-value="Estadia"]').click();
      const nomeField = page.locator('label.mapa-item', { hasText: 'Nome do cliente' });
      await nomeField.getByRole('combobox').click();
      await nomeField.locator('button[data-value="Turista"]').click();
      const telField = page.locator('label.mapa-item', { hasText: 'Telefone (WhatsApp)' });
      await telField.getByRole('combobox').click();
      await telField.locator('button[data-value="Zap"]').click();

      await expect(page.locator('.kpi.ok b')).toHaveText('1');
      await page.getByRole('button', { name: 'Continuar →' }).click();

      // Sem check-in/check-out -> Automático fica desabilitado e Envio único ativo
      await expect(
        page.locator('.modo-card', { hasText: 'Automático (Check-in e Check-out)' })
      ).toBeDisabled();
      await expect(
        page.locator('.modo-card', { hasText: 'Envio único (avulso)' })
      ).toHaveClass(/ativo/);

      // Seleciona o modelo "Dicas para a estadia" (usa nome e hotel)
      await page.locator('.lista-tpl .tpl-opcao', { hasText: 'Dicas para a estadia' }).click();
      await page.getByRole('button', { name: /Ajustar texto para este envio/i }).click();
      await page.locator('textarea').fill('Oi {{1}}, o café da manhã da {{2}} hoje vai até as 11h!');
      await expect(page.locator('.celular .bolha')).toContainText('café da manhã');

      // Troca cadência para rápida
      await page.getByRole('combobox').last().click();
      await page.locator('button[data-value="rapida"]').click();

      await page.getByRole('button', { name: 'Continuar →' }).click();
      await page
        .locator('label.campo', { hasText: 'Nome de identificação' })
        .locator('input')
        .fill(uniqueName);

      // Envio imediato (Enviar agora já vem selecionado)
      await page.getByRole('button', { name: /Enviar agora para 1 clientes/i }).click();
      await expect(page).toHaveURL(/\/envios\/c.+$/);
      createdCampaignId = page.url().split('/').pop() || '';
      await expect(page.locator('h1')).toHaveText(uniqueName);
    } finally {
      if (createdCampaignId) {
        await request.delete(`${API_BASE}/campaigns/${createdCampaignId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
  });

});
