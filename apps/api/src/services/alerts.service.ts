import { env } from '../config/env.js';

export type AlertEvent =
  | 'numero_desconectado'
  | 'numero_reconectado'
  | 'numero_pausado'
  | 'envios_incertos';

export interface AlertPayload {
  evento: AlertEvent;
  titulo: string;
  detalhe: string;
  /** Identifica o alvo do alerta para deduplicação (ex.: id do número). */
  chave?: string;
  dados?: Record<string, unknown>;
}

const lastSentAt = new Map<string, number>();

export function resetAlertDedup() {
  lastSentAt.clear();
}

async function postJson(url: string, body: unknown) {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(5000),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
}

/**
 * Envia um alerta operacional para o webhook (ex.: n8n) e/ou direto para o Telegram.
 * Nunca lança erro: alerta que falha não pode derrubar o worker.
 * Retorna quantos canais receberam o alerta.
 */
export async function sendAlert(alert: AlertPayload, now = Date.now()): Promise<number> {
  const dedupKey = `${alert.evento}:${alert.chave ?? ''}`;
  const last = lastSentAt.get(dedupKey);
  if (last !== undefined && now - last < env.alertDedupMs) return 0;
  lastSentAt.set(dedupKey, now);

  console.warn(`[Alerta] ${alert.titulo}: ${alert.detalhe}`);
  let delivered = 0;

  if (env.alertWebhookUrl) {
    try {
      await postJson(env.alertWebhookUrl, {
        origem: env.brandName.toLowerCase(),
        ...alert,
        em: new Date(now).toISOString(),
      });
      delivered++;
    } catch (err) {
      console.warn('[Alerta] webhook falhou:', (err as Error).message);
    }
  }

  if (env.telegramBotToken && env.telegramChatId) {
    try {
      await postJson(`https://api.telegram.org/bot${env.telegramBotToken}/sendMessage`, {
        chat_id: env.telegramChatId,
        text: `⚠️ ${env.brandName} · ${alert.titulo}\n${alert.detalhe}`,
        disable_web_page_preview: true,
      });
      delivered++;
    } catch (err) {
      console.warn('[Alerta] Telegram falhou:', (err as Error).message);
    }
  }

  return delivered;
}
