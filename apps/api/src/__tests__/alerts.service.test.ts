import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { env } from '../config/env.js';
import { resetAlertDedup, sendAlert } from '../services/alerts.service.js';

describe('alerts.service', () => {
  const prev = { ...env };

  beforeEach(() => {
    resetAlertDedup();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });

  afterEach(() => {
    env.alertWebhookUrl = prev.alertWebhookUrl;
    env.telegramBotToken = prev.telegramBotToken;
    env.telegramChatId = prev.telegramChatId;
    env.alertDedupMs = prev.alertDedupMs;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const alert = {
    evento: 'numero_desconectado' as const,
    chave: 'default',
    titulo: 'WhatsApp caiu',
    detalhe: 'Confira a caixa no Chatwoot',
  };

  it('envia para o webhook (n8n) e para o Telegram', async () => {
    env.alertWebhookUrl = 'https://n8n.exemplo/webhook/alertas';
    env.telegramBotToken = 'bot-token';
    env.telegramChatId = '-100123';
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    expect(await sendAlert(alert, 1_000)).toBe(2);
    expect(fetchMock.mock.calls[0][0]).toBe('https://n8n.exemplo/webhook/alertas');
    const webhookBody = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(webhookBody).toMatchObject({ origem: 'recado', evento: 'numero_desconectado', chave: 'default' });
    expect(fetchMock.mock.calls[1][0]).toBe('https://api.telegram.org/botbot-token/sendMessage');
    const tgBody = JSON.parse(fetchMock.mock.calls[1][1].body);
    expect(tgBody).toMatchObject({ chat_id: '-100123' });
    expect(tgBody.text).toContain('WhatsApp caiu');
  });

  it('não repete o mesmo alerta dentro da janela de deduplicação', async () => {
    env.alertWebhookUrl = 'https://n8n.exemplo/webhook/alertas';
    env.telegramBotToken = '';
    env.alertDedupMs = 60_000;
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, status: 200 });
    vi.stubGlobal('fetch', fetchMock);

    expect(await sendAlert(alert, 0)).toBe(1);
    expect(await sendAlert(alert, 30_000)).toBe(0);
    expect(await sendAlert({ ...alert, chave: 'outro' }, 30_000)).toBe(1);
    expect(await sendAlert(alert, 61_000)).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('nunca lança erro quando o canal falha e não envia nada sem canal configurado', async () => {
    env.alertWebhookUrl = 'https://n8n.exemplo/webhook/alertas';
    env.telegramBotToken = 'bot-token';
    env.telegramChatId = '-100123';
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValueOnce({ ok: false, status: 500 }).mockRejectedValueOnce(new Error('offline'))
    );
    await expect(sendAlert(alert, 0)).resolves.toBe(0);

    env.alertWebhookUrl = '';
    env.telegramBotToken = '';
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    resetAlertDedup();
    expect(await sendAlert({ evento: 'envios_incertos', titulo: 'Sem chave', detalhe: 'd' }, 0)).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
