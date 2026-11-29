import { expect, test } from '@playwright/test';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';

test.describe('Clientes e duplicatas', () => {
  test('lista subida duas vezes: a prévia aponta as duplicatas e o cliente aparece com a ficha editável', async ({
    page,
    request,
  }) => {
    const token = await getAuthToken(request);
    const headers = { Authorization: `Bearer ${token}` };
    const sufixo = String(Date.now()).slice(-4);
    const nome = `Cliente E2E ${sufixo}`;
    const telefone = `(11) 97${sufixo}-${sufixo}`;
    const lista = {
      nome: `[E2E] Lista clientes ${sufixo}`,
      modo: 'jornada',
      cadencia: 'segura',
      linhas: [
        {
          nome,
          telefone,
          unidade: 'Clínica Exemplo',
          inicio: '10/01/2099',
          fim: '15/01/2099',
          observacao: 'Sala 2',
          extras: { Origem: 'Indicação E2E' },
        },
      ],
    };
    let campId = '';
    try {
      const created = await request.post(`${API_BASE}/imports`, { headers, data: lista });
      expect(created.status()).toBe(201);
      campId = (await created.json()).campanha.id;

      // Mesma lista de novo: nada novo para enviar (padrão é não duplicar).
      const previa = await request.post(`${API_BASE}/imports/preview`, { headers, data: lista });
      const { resumo } = await previa.json();
      expect(resumo).toMatchObject({ envios: 0, duplicata: 2 });

      await loginAsAdmin(page);
      await page.goto('/clientes');
      await page.getByLabel('Buscar clientes').fill(nome);
      await page.getByRole('link', { name: nome }).click();
      await expect(page.locator('h1')).toHaveText(nome);
      await expect(page.getByText('Clínica Exemplo').filter({ visible: true }).first()).toBeVisible();
      await expect(page.locator('label.campo', { hasText: 'Origem do cliente' }).locator('input')).toHaveValue('Indicação E2E');

      await page.locator('label.campo', { hasText: 'Observações' }).locator('textarea').fill('Chega de cadeira de rodas');
      await page.getByRole('button', { name: 'Salvar cadastro' }).click();
      await expect(page.getByText('Cadastro salvo.')).toBeVisible();

      // Adianta a boas-vindas agendada (sai à frente da fila, dentro do horário de envio).
      await page.getByRole('button', { name: 'Adiantar' }).first().click();
      await page.getByRole('button', { name: 'Enviar à frente da fila' }).click();
      await expect(page.getByText('Envio adiantado')).toBeVisible();

      // Mensagem nova só para este cliente: variáveis já vêm do cadastro/atendimento.
      await page.getByRole('combobox', { name: 'Escolher mensagem' }).click();
      await page.locator('button[data-value="volte_sempre_pos_atendimento"]').click();
      await expect(page.locator('label.campo', { hasText: 'unidade' }).locator('input')).toHaveValue('Clínica Exemplo');
      await page.getByRole('button', { name: 'Enviar para este cliente' }).click();
      await expect(page.getByText('Mensagem na fila, à frente das demais')).toBeVisible();

      await page.goto('/clientes');
      await page.getByLabel('Filtrar por origem').fill('Indicação E2E');
      await expect(page.getByRole('link', { name: nome })).toBeVisible();

      // Tela do envio de jornada: como o Volte sempre já foi adiantado na ficha, só Boas-vindas segue agendada.
      await page.goto(`/envios/${campId}`);
      await expect(page.getByRole('button', { name: 'Adiantar volte sempre' })).toHaveCount(0);
      await page.getByRole('button', { name: 'Adiantar boas-vindas' }).click();
      await page.getByRole('button', { name: /Enviar boas-vindas agora/ }).click();
      await expect(page.getByText('Boas-vindas liberadas')).toBeVisible();
    } finally {
      if (campId) await request.delete(`${API_BASE}/campaigns/${campId}`, { headers });
      const list = await request.get(`${API_BASE}/campaigns?limit=200`, { headers });
      for (const c of (await list.json()).campanhas as Array<{ id: string; origem: string }>) {
        if (c.origem === 'individual') await request.delete(`${API_BASE}/campaigns/${c.id}`, { headers });
      }
    }
  });

  test('operador cadastra novo cliente manualmente pela tela de clientes e abre a ficha', async ({ page }) => {
    const sufixo = String(Date.now()).slice(-4);
    const nome = `Cliente Manual ${sufixo}`;
    const fone = `(11) 98811-${sufixo}`;

    await loginAsAdmin(page);
    await page.goto('/clientes');
    await page.getByRole('button', { name: '+ Novo cliente' }).first().click();

    const modal = page.getByRole('dialog');
    await modal.locator('label.campo', { hasText: 'Nome *' }).locator('input').fill(nome);
    await modal.locator('label.campo', { hasText: 'WhatsApp *' }).locator('input').fill(fone);
    await modal.locator('label.campo', { hasText: 'Origem do cliente' }).locator('input').fill('Balcão Porto');
    await modal.getByRole('button', { name: 'Cadastrar e abrir ficha' }).click();

    await expect(page.locator('h1')).toHaveText(nome);
    await expect(page.locator('label.campo', { hasText: 'Origem do cliente' }).locator('input')).toHaveValue('Balcão Porto');
  });
});
