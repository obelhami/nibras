/**
 * lib/crypto.ts — Utilitaire de hachage partagé.
 * Utilisé pour hacher les refresh tokens en base.
 */
import crypto from 'crypto';

export function hashToken(token: string): string {
  return crypto.createHash('sha256').update(token).digest('hex');
}