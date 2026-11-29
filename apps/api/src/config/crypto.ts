import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { env } from './env.js';

const PREFIX = 'enc:v1:';
const ALGO = 'aes-256-gcm';

function deriveKey(): Buffer {
  const material = env.credentialsSecret || env.jwtSecret;
  return Buffer.from(hkdfSync('sha256', material, 'recado-credentials-salt', 'whatsapp-token-v1', 32));
}

/** Criptografa credenciais sensíveis (ex.: token do Chatwoot) em repouso com AES-256-GCM. */
export function encryptSecret(plaintext: string | null | undefined): string {
  const clean = (plaintext ?? '').trim();
  if (!clean) return '';
  if (clean.startsWith(PREFIX)) return clean;
  const iv = randomBytes(12);
  const cipher = createCipheriv(ALGO, deriveKey(), iv);
  const encrypted = Buffer.concat([cipher.update(clean, 'utf8'), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${PREFIX}${iv.toString('hex')}:${tag.toString('hex')}:${encrypted.toString('hex')}`;
}

let decryptWarned = false;

export function isEncryptedSecret(stored: string | null | undefined): boolean {
  return (stored ?? '').trim().startsWith(PREFIX);
}

/**
 * Descriptografa credenciais salvas (aceita valor legado em texto puro sem prefixo).
 * Valor cifrado que não abre (chave trocada ou dado corrompido) volta vazio e fica no log:
 * quem chama cai no token do .env, e o admin precisa salvar a chave de novo.
 */
export function decryptSecret(stored: string | null | undefined): string {
  const clean = (stored ?? '').trim();
  if (!clean) return '';
  if (!clean.startsWith(PREFIX)) return clean;
  const parts = clean.slice(PREFIX.length).split(':');
  try {
    if (parts.length !== 3) throw new Error('formato inválido');
    const [ivHex, tagHex, dataHex] = parts;
    const decipher = createDecipheriv(ALGO, deriveKey(), Buffer.from(ivHex, 'hex'));
    decipher.setAuthTag(Buffer.from(tagHex, 'hex'));
    return Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]).toString('utf8');
  } catch {
    if (!decryptWarned) {
      decryptWarned = true;
      console.warn(
        '[Credenciais] Não foi possível descriptografar um token salvo. A chave (CREDENTIALS_SECRET ou JWT_SECRET) ' +
          'mudou? Salve a chave do Chatwoot de novo nas Configurações Avançadas.'
      );
    }
    return '';
  }
}

export function resetDecryptWarning() {
  decryptWarned = false;
}
