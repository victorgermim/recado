import { expect, test } from '@playwright/test';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';
import { criarUsuarioNoBanco, removerUsuarioNoBanco } from './helpers/db';

test.describe('Permissões, senha e cancelamento', () => {
  test('operador não vê configurações de admin e troca a própria senha', async ({ page }) => {
    const email = `op.perm.${Date.now()}@exemplo.com`;
    try {
      await criarUsuarioNoBanco({ name: 'Operadora Permissões', email, password: 'senha-inicial-1' });

      await page.goto('/login');
      await page.getByLabel('E-mail da equipe').fill(email);
      await page.getByLabel('Senha').fill('senha-inicial-1');
      await page.getByRole('button', { name: /Entrar no Recado/i }).click();
      await expect(page).toHaveURL(/\/envios$/);

      await page.goto('/canais');
      await expect(page.getByRole('heading', { name: /Canais de envio/ })).toBeVisible();
      await expect(page.locator('summary', { hasText: 'Configurações avançadas de conexão' })).toHaveCount(0);
      await expect(page.locator('summary', { hasText: 'Equipe e acessos' })).toHaveCount(0);
      await expect(page.getByRole('button', { name: 'Buscar canais disponíveis' })).toHaveCount(0);

      // Troca de senha pela tela Minha conta (clicando no perfil da barra lateral)
      await page.locator('.usuario-rodape a.usuario-link').click();
      await expect(page).toHaveURL(/\/conta$/);
      await page.getByLabel('Senha atual').fill('senha-inicial-1');
      await page.getByLabel('Nova senha', { exact: true }).fill('senha-nova-123');
      await page.getByLabel('Repita a nova senha').fill('senha-nova-123');
      await page.getByRole('button', { name: 'Salvar nova senha' }).click();
      await expect(page.getByText('Senha alterada com sucesso.')).toBeVisible();

      // Continua logada com o token novo e entra de novo com a senha nova.
      await page.goto('/envios');
      await expect(page.locator('h1')).toHaveText('Envios');
      await page.locator('.usuario-rodape a.usuario-link').click();
      await page.getByRole('button', { name: 'Sair da conta' }).click();
      await page.goto('/login');
      await page.getByLabel('E-mail da equipe').fill(email);
      await page.getByLabel('Senha').fill('senha-nova-123');
      await page.getByRole('button', { name: /Entrar no Recado/i }).click();
      await expect(page).toHaveURL(/\/envios$/);
    } finally {
      await removerUsuarioNoBanco(email);
    }
  });

  test('cancela os envios restantes e exclui o envio com confirmação', async ({ page, request }) => {
    const token = await getAuthToken(request);
    const futureTs = Date.now() + 86_400_000;
    const nome = `[E2E] Cancelar ${Date.now()}`;
    const createRes = await request.post(`${API_BASE}/campaigns`, {
      headers: { Authorization: `Bearer ${token}` },
      data: {
        nome,
        template: 'boas_vindas_checkin',
        agendadaPara: futureTs,
        mensagens: [
          { nome: 'Pax Um', telefone: '5511999776621', variaveis: ['Um'], agendadaPara: futureTs },
          { nome: 'Pax Dois', telefone: '5511999776622', variaveis: ['Dois'], agendadaPara: futureTs },
        ],
      },
    });
    expect(createRes.status()).toBe(201);
    const campId = (await createRes.json()).campanha.id;

    await loginAsAdmin(page);
    await page.goto(`/envios/${campId}`);
    await expect(page.locator('h1')).toHaveText(nome);

    await page.getByRole('button', { name: 'Cancelar envios restantes' }).click();
    await page.getByRole('button', { name: 'Cancelar 2 mensagens' }).click();
    await expect(page.getByText('2 mensagens canceladas')).toBeVisible();
    await expect(page.locator('.abas button', { hasText: /^Cancelado/ })).toContainText('(2)');

    await page.getByRole('button', { name: 'Excluir envio' }).click();
    await page.getByRole('button', { name: 'Excluir de vez, com o histórico' }).click();
    await expect(page).toHaveURL(/\/envios$/);

    const gone = await request.get(`${API_BASE}/campaigns/${campId}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    expect(gone.status()).toBe(404);
  });
});
