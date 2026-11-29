import { APIRequestContext, expect, Page } from '@playwright/test';

export const API_BASE = `http://localhost:${process.env.E2E_API_PORT || '3333'}/api`;

export async function loginAsAdmin(page: Page) {
  await page.goto('/login');
  await page.getByLabel('E-mail da equipe').fill('demo@exemplo.com');
  await page.getByLabel('Senha').fill('recado-demo');
  await page.getByRole('button', { name: /Entrar no Recado/i }).click();
  await expect(page).toHaveURL(/\/envios$/);
  await expect(page.locator('h1')).toHaveText('Envios');
}

export async function getAuthToken(request: APIRequestContext): Promise<string> {
  const res = await request.post(`${API_BASE}/auth/login`, {
    data: {
      email: 'demo@exemplo.com',
      password: 'recado-demo',
    },
  });
  expect(res.ok()).toBeTruthy();
  const data = await res.json();
  return data.token;
}
