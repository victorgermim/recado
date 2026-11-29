export const API_URL = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3333/api';
const LEGACY_TOKEN_KEY = 'recado-token';

/** Remove qualquer JWT antigo gravado no localStorage por versões anteriores. */
export function clearLegacyStoredToken(): void {
  if (typeof window === 'undefined') return;
  localStorage.removeItem(LEGACY_TOKEN_KEY);
}

/**
 * Revoga a sessão atual no servidor (limpa cookie HttpOnly e invalida o JWT).
 * Falha de rede ou sessão já expirada não impede sair do painel.
 */
export async function revokeSession(): Promise<void> {
  clearLegacyStoredToken();
  try {
    await apiRequest('/auth/logout', { method: 'POST', body: JSON.stringify({}) });
  } catch {
    // Sem rede ou sessão já inválida: o painel sai mesmo assim.
  }
}

export async function apiRequest<T = any>(path: string, init?: RequestInit): Promise<T> {
  const hasBody = init?.body !== undefined && init?.body !== null;
  const res = await fetch(`${API_URL}${path}`, {
    ...init,
    credentials: 'include',
    headers: {
      'X-Requested-With': 'recado',
      ...(hasBody ? { 'Content-Type': 'application/json' } : {}),
      ...(init?.headers ?? {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const message = data?.error || data?.message || `Erro HTTP ${res.status}`;
    const error = new Error(message) as Error & { status?: number };
    error.status = res.status;
    throw error;
  }
  return data as T;
}
