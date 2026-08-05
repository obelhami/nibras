/**
 * Symmetric encryption for secrets stored at rest (Trello OAuth tokens today;
 * any future integration token can reuse this instead of duplicating it).
 *
 * AES-256-GCM, key derived from TOKEN_ENCRYPTION_KEY via SHA-256 so any
 * length of env value still yields a valid 32-byte key.
 *
 * Lot 02-A — TOKEN_ENCRYPTION_KEY obligatoire en production.
 */
import crypto from 'crypto';

const ALGORITHM = 'aes-256-gcm';
const IV_LENGTH = 12;

// Lot 02-A — Garde-fou : TOKEN_ENCRYPTION_KEY obligatoire en production
if (!process.env.TOKEN_ENCRYPTION_KEY && process.env.NODE_ENV === 'production') {
  console.error('❌ FATAL: TOKEN_ENCRYPTION_KEY is required in production. Exiting.');
  process.exit(1);
}

function getKey(): Buffer {
  const secret = process.env.TOKEN_ENCRYPTION_KEY ?? 'dev-token-encryption-key';
  return crypto.createHash('sha256').update(secret).digest();
}

/** Encrypts a plaintext secret into a single `iv:authTag:ciphertext` hex string. */
export function encryptSecret(plainText: string): string {
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv(ALGORITHM, getKey(), iv);
  const encrypted = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()]);
  const authTag = cipher.getAuthTag();
  return `${iv.toString('hex')}:${authTag.toString('hex')}:${encrypted.toString('hex')}`;
}

/** Reverses encryptSecret(). Throws if the value is malformed or the key doesn't match. */
export function decryptSecret(cipherText: string): string {
  const parts = cipherText.split(':');
  if (parts.length !== 3) {
    throw new Error('Malformed encrypted value');
  }
  const [ivHex, authTagHex, dataHex] = parts as [string, string, string];
  const decipher = crypto.createDecipheriv(ALGORITHM, getKey(), Buffer.from(ivHex, 'hex'));
  decipher.setAuthTag(Buffer.from(authTagHex, 'hex'));
  const decrypted = Buffer.concat([decipher.update(Buffer.from(dataHex, 'hex')), decipher.final()]);
  return decrypted.toString('utf8');
}

/**
 * Lot 02-A — Hachage SHA-256 des refresh tokens avant stockage en base.
 * Déterministe : même entrée = même hash. Ne pas utiliser pour les mots de passe.
 */
export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}