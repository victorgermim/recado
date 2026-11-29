import { expect, test } from '@playwright/test';
import { loginAsAdmin } from './helpers/auth';

function sender(id: string, extra: Record<string, unknown> = {}) {
  return {
    id,
    principal: id === 'default',
    nomeCaixa: id === 'default' ? 'Principal' : 'Canal E2E',
    numero: id === 'default' ? '+5511999990000' : '+5511900009999',
    inboxId: id === 'default' ? '7' : '99',
    status: id === 'default' ? 'CONNECTED' : 'DISCONNECTED',
    provider: 'chatwoot',
    ativo: true,
    cadenciaPadrao: 'conservadora',
    limiteDiario: null,
    enviadasHoje: 0,
    pausaMotivo: null,
    proximoEnvioEm: null,
    contatos: 0,
    ...extra,
  };
}

test.describe('Canais de envio no painel', () => {
  test('canal desconectado: "Conferir agora" consulta o provedor e mostra o canal pronto', async ({ page }) => {
    // O provedor é simulado: o teste não fala com nenhum Chatwoot.
    let numeros = [sender('default'), sender('num-e2e')];
    await page.route('**/api/senders', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ numeros }) })
    );
    await page.route('**/api/senders/num-e2e/refresh', async (route) => {
      numeros = [sender('default'), sender('num-e2e', { status: 'CONNECTED' })];
      await route.fulfill({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ numero: numeros[1] }),
      });
    });

    await loginAsAdmin(page);
    await page.goto('/canais');
    const linha = page.locator('tr', { hasText: 'Canal E2E' });
    await expect(linha).toContainText('Desconectado');
    await linha.getByRole('button', { name: 'Conferir agora' }).click();
    await expect(page.getByText('Canal conferido no provedor.')).toBeVisible();
    await expect(linha).toContainText('Pronto para enviar');
  });

  test('com vários números, o menu e o radar mostram quantos estão enviando', async ({ page }) => {
    const numeros = [
      sender('default', { enviadasHoje: 412 }),
      sender('num-2', { nomeCaixa: 'Canal 2', status: 'CONNECTED', limiteDiario: 300, enviadasHoje: 120 }),
      sender('num-3', { nomeCaixa: 'Canal 3', status: 'DISCONNECTED' }),
    ];
    await page.route('**/api/senders', (route) =>
      route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ numeros }) })
    );

    await loginAsAdmin(page);
    await page.goto('/envios');

    // O status dos canais fica no item "Canais" da lateral.
    const item = page.locator('aside.lateral .nav-numeros > a');
    await expect(item).toContainText('Canais');
    await expect(item.locator('.nav-status')).toHaveText('2/3');
    await expect(item.locator('.nav-status')).toHaveClass(/atencao/);

    await item.hover();
    const lista = page.locator('#nav-numeros-resumo');
    await expect(lista).toBeVisible();
    await expect(lista).toContainText('2 de 3 canais enviando');
    await expect(lista).toContainText('1 desconectado');
    await expect(lista).toContainText('120/300 hoje');
    await page.keyboard.press('Escape');
    await expect(lista).toBeHidden();

    // O radar do dashboard usa a mesma regra e lista cada número.
    await expect(page.locator('.radar-status')).toContainText('2 de 3 canais enviando');
    await expect(page.locator('.radar-numeros li')).toHaveCount(3);
    await expect(page.locator('.radar-numeros')).toContainText('Canal 3');
  });
});
