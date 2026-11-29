import { expect, test } from '@playwright/test';
import { API_BASE, getAuthToken, loginAsAdmin } from './helpers/auth';

test.describe('Automações e Mensagens Prontas', () => {
  test('ajusta e restaura stepper de regra na tela de Automação', async ({ page }) => {
    await loginAsAdmin(page);
    await page.goto('/automacao');

    const welcomeCard = page.locator('article.regra-card').first();
    await expect(welcomeCard).toContainText('Boas-vindas');

    const stepperValue = welcomeCard.locator('.stepper b');
    const initialText = (await stepperValue.innerText()).trim();

    await welcomeCard.locator('.stepper button', { hasText: '+' }).click();
    await expect(stepperValue).not.toHaveText(initialText);

    await welcomeCard.locator('.stepper button', { hasText: '−' }).click();
    await expect(stepperValue).toHaveText(initialText);
  });

  test('alterna switch ativar/desativar, altera horário e template na tela de Automação e restaura estado', async ({
    page,
    request,
  }) => {
    const token = await getAuthToken(request);
    const initialRes = await request.get(`${API_BASE}/automations`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const { regras } = await initialRes.json();
    const originalWelcome = regras.find((r: any) => r.id === 'boas_vindas');

    await loginAsAdmin(page);
    await page.goto('/automacao');

    try {
      const welcomeCard = page.locator('article.regra-card').first();
      const toggleBtn = welcomeCard.locator('button.switch');

      // Desativa regra -> card fica pausado e timeline exibe "Desativada"
      await toggleBtn.click();
      await expect(welcomeCard).toHaveClass(/pausada/);
      await expect(page.locator('.jornada-item').first()).toContainText('Desativada');

      // Reativa regra
      await toggleBtn.click();
      await expect(welcomeCard).toHaveClass(/ativa/);

      // Altera horário e verifica no preview da bolha
      const timeInput = welcomeCard.locator('input[type="time"]');
      await timeInput.fill('11:45');
      await expect(welcomeCard.locator('.bolha-hora')).toContainText('11:45');

      // Altera template selecionado e confirma persistência após reload
      await welcomeCard.getByRole('combobox').click();
      await welcomeCard.locator('button[data-value="lembrete_fim"]').click();
      await expect(welcomeCard.locator('.bolha')).toContainText('Seu período na');

      await page.reload();
      await expect(page.locator('article.regra-card').first().locator('input[type="time"]')).toHaveValue('11:45');
    } finally {
      if (originalWelcome) {
        await request.patch(`${API_BASE}/automations/boas_vindas`, {
          headers: { Authorization: `Bearer ${token}` },
          data: {
            ativa: originalWelcome.ativa,
            dias: originalWelcome.dias,
            horario: originalWelcome.horario,
            templateNome: originalWelcome.templateNome,
          },
        });
      }
    }
  });

  test('valida campos obrigatórios no modal de nova mensagem e cria mensagem COMERCIAL', async ({
    page,
    request,
  }) => {
    const uniqueTitle = `[E2E] Oferta Aula experimental ${Date.now()}`;
    const token = await getAuthToken(request);

    await loginAsAdmin(page);
    await page.goto('/templates');

    try {
      await page.getByRole('button', { name: '+ Nova mensagem' }).click();
      const modal = page.locator('.modal');
      await expect(modal).toBeVisible();

      const titleInput = modal.getByPlaceholder('Ex.: Lembrete de fim do período');
      const saveBtn = modal.getByRole('button', { name: 'Salvar mensagem pronta' });

      // Título vazio desabilita salvar
      await titleInput.fill('   ');
      await expect(saveBtn).toBeDisabled();

      // Preenche título e categoria COMERCIAL
      await titleInput.fill(uniqueTitle);
      await modal.getByRole('combobox').first().click();
      await modal.locator('button[data-value="COMERCIAL"]').click();
      await expect(saveBtn).toBeEnabled();
      await saveBtn.click();
      await expect(modal).toBeHidden();

      // Filtra aba "Relacionamento e pesquisa" e encontra o template criado
      await page.getByRole('button', { name: /Relacionamento e pesquisa/i }).click();
      await expect(page.locator('.tpl-cartao', { hasText: uniqueTitle })).toBeVisible();
    } finally {
      const listRes = await request.get(`${API_BASE}/templates`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (listRes.ok()) {
        const { templates } = await listRes.json();
        for (const tpl of templates as Array<{ nome: string; titulo: string }>) {
          if (tpl.titulo === uniqueTitle) {
            await request.delete(`${API_BASE}/templates/${tpl.nome}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
          }
        }
      }
    }
  });

  test('filtra abas, busca, cria, edita e exclui mensagem pronta com confirmação em /templates', async ({
    page,
    request,
  }) => {
    const uniqueTitle = `[E2E] Transfer Teste ${Date.now()}`;
    const editedTitle = `${uniqueTitle} Editado`;
    const token = await getAuthToken(request);

    await loginAsAdmin(page);
    await page.goto('/templates');

    try {
      await page.getByRole('button', { name: /Operacionais e avisos/i }).click();
      await page.getByRole('button', { name: /Relacionamento e pesquisa/i }).click();
      await page.getByRole('button', { name: /^Todas/i }).click();

      await page.getByRole('button', { name: '+ Nova mensagem' }).click();
      const modal = page.locator('.modal');
      await expect(modal).toBeVisible();

      await modal.getByPlaceholder('Ex.: Lembrete de fim do período').fill(uniqueTitle);
      await modal.getByRole('button', { name: '+ Unidade' }).click();
      await modal.getByRole('button', { name: 'Salvar mensagem pronta' }).click();

      await expect(modal).toBeHidden();
      const card = page.locator('.tpl-cartao', { hasText: uniqueTitle });
      await expect(card).toBeVisible();

      // Busca pelo título criado e edita a mensagem
      await page.getByPlaceholder('Buscar mensagem pronta…').fill(uniqueTitle);
      await expect(page.locator('.tpl-cartao')).toHaveCount(1);

      await card.getByRole('button', { name: 'Editar' }).click();
      await expect(modal.getByRole('heading', { name: 'Editar mensagem pronta' })).toBeVisible();
      await modal.getByPlaceholder('Ex.: Lembrete de fim do período').fill(editedTitle);
      await modal.getByRole('button', { name: 'Salvar alterações' }).click();
      await expect(modal).toBeHidden();

      await page.getByPlaceholder('Buscar mensagem pronta…').fill(editedTitle);
      const editedCard = page.locator('.tpl-cartao', { hasText: editedTitle });
      await expect(editedCard).toBeVisible();

      // Exclui pela própria interface usando confirmação inline
      await editedCard.getByRole('button', { name: 'Excluir' }).click();
      await editedCard.getByRole('button', { name: 'Confirmar' }).click();
      await expect(page.getByText('Nenhuma mensagem encontrada')).toBeVisible();
      await page.getByRole('button', { name: 'Limpar filtros' }).click();
      await expect(page.locator('.tpl-cartao', { hasText: editedTitle })).toHaveCount(0);
    } finally {
      const listRes = await request.get(`${API_BASE}/templates`, {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (listRes.ok()) {
        const { templates } = await listRes.json();
        for (const tpl of templates as Array<{ nome: string; titulo: string }>) {
          if (tpl.titulo === uniqueTitle || tpl.titulo === editedTitle) {
            await request.delete(`${API_BASE}/templates/${tpl.nome}`, {
              headers: { Authorization: `Bearer ${token}` },
            });
          }
        }
      }
    }
  });
});
