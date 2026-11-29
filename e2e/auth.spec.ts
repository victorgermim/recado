import { expect, test } from '@playwright/test';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';
import { criarUsuarioNoBanco, removerUsuarioNoBanco, SENHA_PROVISORIA_E2E } from './helpers/db';

test.describe('Autenticação', () => {
  test('redireciona raiz / para /login quando deslogado e para /envios quando autenticado', async ({
    page,
  }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);

    await loginAsAdmin(page);
    await page.goto('/');
    await expect(page).toHaveURL(/\/envios$/);
  });

  test('redireciona usuário não autenticado para /login', async ({ page }) => {
    await page.goto('/envios');
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByRole('heading', { name: 'Recado' })).toBeVisible();
  });

  test('redireciona para /login e limpa localStorage quando token JWT é inválido ou expirado', async ({
    page,
  }) => {
    await page.addInitScript(() => {
      localStorage.setItem('recado-token', 'jwt.expirado.invalido');
    });

    await page.goto('/envios');
    await expect(page).toHaveURL(/\/login$/);
    const stored = await page.evaluate(() => localStorage.getItem('recado-token'));
    expect(stored).toBeNull();
  });

  test('exibe erro com credenciais inválidas', async ({ page }) => {
    await page.goto('/login');
    await page.getByLabel('E-mail da equipe').fill('demo@exemplo.com');
    await page.getByLabel('Senha').fill('senha-incorreta');
    await page.getByRole('button', { name: /Entrar no Recado/i }).click();

    await expect(page.locator('.tag-erro')).toContainText(/Credenciais inválidas/i);
    await expect(page).toHaveURL(/\/login$/);
  });

  test('faz login usando preenchimento demo, alterna exibição da senha e sai pela tela Minha conta', async ({
    page,
    request,
  }) => {
    await page.goto('/login');

    const passInput = page.getByLabel('Senha');
    await expect(passInput).toHaveAttribute('type', 'password');
    await page.getByRole('button', { name: 'Exibir caracteres' }).click();
    await expect(passInput).toHaveAttribute('type', 'text');
    await page.getByRole('button', { name: 'Ocultar caracteres' }).click();
    await expect(passInput).toHaveAttribute('type', 'password');

    // Usa o botão Preencher da caixa de demonstração se visível, ou preenche direto
    const demoBtn = page.getByRole('button', { name: 'Preencher' });
    if (await demoBtn.isVisible()) {
      await demoBtn.click();
    } else {
      await page.getByLabel('E-mail da equipe').fill('demo@exemplo.com');
      await passInput.fill('recado-demo');
    }

    await page.getByRole('button', { name: /Entrar no Recado/i }).click();
    await expect(page).toHaveURL(/\/envios$/);

    // Sessão autenticada via cookie HttpOnly (nunca gravada em localStorage nem acessível via document.cookie)
    const storedToken = await page.evaluate(() => localStorage.getItem('recado-token'));
    expect(storedToken).toBeNull();
    const visibleCookie = await page.evaluate(() => document.cookie);
    expect(visibleCookie).not.toContain('recado_session');

    const cookies = await page.context().cookies();
    const sessionCookie = cookies.find((c) => c.name === 'recado_session');
    expect(sessionCookie).toBeTruthy();
    expect(sessionCookie?.httpOnly).toBe(true);
    expect(
      (
        await request.get(`${API_BASE}/auth/me`, {
          headers: { Cookie: `recado_session=${sessionCookie!.value}` },
        })
      ).status()
    ).toBe(200);

    // O "Sair" fica na tela Minha conta, aberta pelo perfil no rodapé da lateral.
    await page.locator('.usuario-rodape a.usuario-link').click();
    await expect(page).toHaveURL(/\/conta$/);
    await page.getByRole('button', { name: 'Sair da conta' }).click();
    await expect(page).toHaveURL(/\/login$/);

    // O cookie desta sessão foi revogado no servidor: mesmo copiado, não vale mais.
    await expect
      .poll(
        async () =>
          (
            await request.get(`${API_BASE}/auth/me`, {
              headers: { Cookie: `recado_session=${sessionCookie!.value}` },
            })
          ).status()
      )
      .toBe(401);
  });

  test('usuário criado pelo banco loga com senha própria', async ({ page }) => {
    const opEmail = `op.login.${Date.now()}@exemplo.com`;
    try {
      await criarUsuarioNoBanco({ name: 'Operador Login E2E', email: opEmail, password: 'oppassword123' });

      await page.goto('/login');
      await page.getByLabel('E-mail da equipe').fill(opEmail);
      await page.getByLabel('Senha').fill('oppassword123');
      await page.getByRole('button', { name: /Entrar no Recado/i }).click();

      await expect(page).toHaveURL(/\/envios$/);
      await expect(page.locator('.usuario-rodape')).toContainText('Operador Login E2E');
    } finally {
      await removerUsuarioNoBanco(opEmail);
    }
  });

  test('primeiro acesso: entra com a senha provisória e só vê o painel depois de definir a própria', async ({
    page,
    request,
  }) => {
    const email = `primeiro.acesso.${Date.now()}@exemplo.com`;
    try {
      // O mesmo INSERT do docs/usuarios-e-acessos.md: sem senha (password_hash vazio).
      await criarUsuarioNoBanco({ name: 'Primeiro Acesso E2E', email, role: 'admin' });

      await page.goto('/login');
      await page.getByLabel('E-mail da equipe').fill(email);
      await page.getByLabel('Senha').fill(SENHA_PROVISORIA_E2E);
      await page.getByRole('button', { name: /Entrar no Recado/i }).click();

      const dialog = page.getByRole('dialog', { name: 'Defina sua senha' });
      await expect(dialog).toBeVisible();
      // Nada do painel aparece, e a janela não tem como ser fechada sem definir a senha.
      await expect(page.locator('.usuario-rodape')).toHaveCount(0);
      await expect(dialog.getByRole('button', { name: 'Dispensar janela' })).toHaveCount(0);
      await page.keyboard.press('Escape');
      await expect(dialog).toBeVisible();

      // A sessão provisória não acessa a API de dados.
      const cookie = (await page.context().cookies()).find((c) => c.name === 'recado_session');
      const bloqueado = await request.get(`${API_BASE}/campaigns`, {
        headers: { Cookie: `recado_session=${cookie!.value}` },
      });
      expect(bloqueado.status()).toBe(403);

      await dialog.getByLabel('Senha provisória').fill(SENHA_PROVISORIA_E2E);
      await dialog.getByLabel('Nova senha', { exact: true }).fill('minha-senha-e2e-1');
      await dialog.getByLabel('Repita a nova senha').fill('minha-senha-e2e-1');
      await dialog.getByRole('button', { name: 'Salvar nova senha' }).click();

      await expect(page.locator('.usuario-rodape')).toContainText('Primeiro Acesso E2E');
      await expect(dialog).toHaveCount(0);

      // Saiu e voltou: a provisória não vale mais; a senha nova sim.
      await page.locator('.usuario-rodape a.usuario-link').click();
      await expect(page).toHaveURL(/\/conta$/);
      await page.getByRole('button', { name: 'Sair da conta' }).click();
      await expect(page).toHaveURL(/\/login$/);
      await page.getByLabel('E-mail da equipe').fill(email);
      await page.getByLabel('Senha').fill(SENHA_PROVISORIA_E2E);
      await page.getByRole('button', { name: /Entrar no Recado/i }).click();
      await expect(page.locator('.tag-erro')).toContainText('Credenciais inválidas');
      await page.getByLabel('Senha').fill('minha-senha-e2e-1');
      await page.getByRole('button', { name: /Entrar no Recado/i }).click();
      await expect(page).toHaveURL(/\/envios$/);
    } finally {
      await removerUsuarioNoBanco(email);
    }
  });
});
