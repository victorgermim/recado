import { expect, test } from '@playwright/test';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';

test.describe('Canais de envio, opt-out e pausa', () => {
  test('mostra o painel de números e registra/libera um pedido de saída', async ({ page, request }) => {
    const token = await getAuthToken(request);
    const telefone = '5511999776600';
    try {
      await loginAsAdmin(page);
      await page.goto('/canais');

      await expect(page.getByRole('heading', { name: /Canais de envio/ })).toBeVisible();
      await expect(page.getByRole('button', { name: 'Buscar caixas disponíveis' })).toBeVisible();

      await page.locator('summary', { hasText: 'Pediram para não receber' }).click();
      await page.getByLabel('Telefone para não receber mensagens').fill('(11) 99977-6600');
      await page.getByRole('button', { name: 'Registrar pedido' }).click();
      await expect(page.getByText('não recebe mais mensagens')).toBeVisible();

      const row = page.locator('ul.motivos li', { hasText: '(11) 99977-6600' });
      await expect(row).toBeVisible();
      await row.getByRole('button', { name: 'Liberar' }).click();
      await expect(page.getByText('liberado para receber mensagens de novo')).toBeVisible();
      await expect(row).toBeHidden();
    } finally {
      await request.delete(`${API_BASE}/contacts/${telefone}/opt-out`, {
        headers: { Authorization: `Bearer ${token}` },
      });
    }
  });

  test('pausa e retoma um envio pela tela de detalhes', async ({ page, request }) => {
    const token = await getAuthToken(request);
    const futureTs = Date.now() + 86_400_000;
    let campId = '';
    try {
      const createRes = await request.post(`${API_BASE}/campaigns`, {
        headers: { Authorization: `Bearer ${token}` },
        data: {
          nome: `[E2E] Pausa ${Date.now()}`,
          template: 'boas_vindas_checkin',
          agendadaPara: futureTs,
          mensagens: [
            { nome: 'Pax Pausa', telefone: '5511999776611', variaveis: ['Pax'], agendadaPara: futureTs },
          ],
        },
      });
      expect(createRes.status()).toBe(201);
      campId = (await createRes.json()).campanha.id;

      await loginAsAdmin(page);
      await page.goto(`/envios/${campId}`);

      await page.getByRole('button', { name: 'Pausar envio' }).click();
      await expect(page.getByText('Envio pausado: nada mais sai')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Retomar envio' })).toBeVisible();

      await page.getByRole('button', { name: 'Retomar envio' }).click();
      await expect(page.getByText('Envio retomado')).toBeVisible();
      await expect(page.getByRole('button', { name: 'Pausar envio' })).toBeVisible();
    } finally {
      if (campId) {
        await request.delete(`${API_BASE}/campaigns/${campId}`, {
          headers: { Authorization: `Bearer ${token}` },
        });
      }
    }
  });
});
