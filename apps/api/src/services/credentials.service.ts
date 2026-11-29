import { encryptSecret, isEncryptedSecret } from '../config/crypto.js';
import { prisma } from '../config/prisma.js';

/**
 * Criptografa em repouso os tokens que ainda estão em texto puro (gravados antes da
 * criptografia existir). Roda no boot da API; é idempotente e não toca no que já está cifrado.
 */
export async function encryptLegacyConnectionSecrets(): Promise<number> {
  const rows = await prisma.whatsappConnection.findMany({ select: { id: true, token: true } });
  let migradas = 0;
  for (const row of rows) {
    if (!row.token || isEncryptedSecret(row.token)) continue;
    await prisma.whatsappConnection.update({ where: { id: row.id }, data: { token: encryptSecret(row.token) } });
    migradas++;
  }
  return migradas;
}
