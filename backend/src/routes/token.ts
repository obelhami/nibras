/**
 * Auth — Refresh token endpoint.
 *
 * Lot 02-A :
 * - Tokens hachés en base (SHA-256)
 * - Rotation : révoque l'ancien, émet un nouveau
 * - Rate limiting : 10 req / 15 min par IP
 * - userId signé avec String(user.id) et non user.email
 */
import { Elysia, t } from 'elysia';
import jsonwebtoken from 'jsonwebtoken';
import { db } from '../../db';
import { createAccessToken, createRefreshToken } from '../lib/jwt';
import { hashToken } from '../lib/crypto';
import { checkRateLimit, clientIpFromHeaders } from '../lib/rateLimit';

const jwtSecret = process.env.JWT_SECRET ?? 'dev-secret-change-me';

export default new Elysia().post(
  '/auth/refresh',
  async ({ body, headers, set }) => {

    // Rate limiting
    const ip = clientIpFromHeaders(headers as Record<string, string | undefined>);
    const rl = checkRateLimit(`refresh:${ip}`, 10, 15 * 60_000);
    if (!rl.allowed) {
      set.status = 429;
      (set.headers as Record<string, string>)['retry-after'] = String(rl.retryAfterSeconds);
      return { message: 'Too many refresh attempts. Please try again later.', code: 'RATE_LIMITED' };
    }

    const { refreshToken } = body;

    // Vérifie la signature JWT avant toute requête DB
    let payload: { email: string };
    try {
      payload = jsonwebtoken.verify(refreshToken, jwtSecret) as { email: string };
    } catch {
      set.status = 401;
      return { message: 'Invalid refresh token' };
    }

    // Cherche le token haché en base
    const tokenHash = hashToken(refreshToken);
    const result = await db.execute({
      sql: 'SELECT * FROM refresh_tokens WHERE token = ?',
      args: [tokenHash],
    });

    const storedToken = result.rows[0] as unknown as {
      token: string;
      email: string;
      expires_at: string;
    } | undefined;

    if (!storedToken) {
      set.status = 401;
      return { message: 'Invalid or already used refresh token' };
    }

    if (new Date(storedToken.expires_at) < new Date()) {
      await db.execute({ sql: 'DELETE FROM refresh_tokens WHERE token = ?', args: [tokenHash] });
      set.status = 401;
      return { message: 'Refresh token expired, please login again' };
    }

    // Récupère l'utilisateur
    const userResult = await db.execute({
      sql: 'SELECT id, username, email, role, is_active FROM users WHERE email = ?',
      args: [payload.email],
    });

    const user = userResult.rows[0] as unknown as {
      id: string; username: string; email: string; role: string | null; is_active: number | null;
    } | undefined;

    if (!user) {
      set.status = 401;
      return { message: 'User not found' };
    }

    if (user.is_active === 0) {
      set.status = 403;
      return { message: 'Account is suspended. Contact an administrator.' };
    }

    // Lot 02-A — Rotation : révoque l'ancien token
    await db.execute({ sql: 'DELETE FROM refresh_tokens WHERE token = ?', args: [tokenHash] });

    // Lot 02-A — Émet un nouveau pair avec String(user.id)
    const newAccessToken = createAccessToken({
      id: user.id,
      username: user.username,
      email: user.email,
      role: user.role,
    });
    const newRefreshToken = createRefreshToken({ email: user.email });
    const newTokenHash = hashToken(newRefreshToken);

    const expiresAt = new Date();
    expiresAt.setDate(expiresAt.getDate() + 7);
    await db.execute({
      sql: 'INSERT INTO refresh_tokens (token, email, expires_at) VALUES (?, ?, ?)',
      args: [newTokenHash, user.email, expiresAt.toISOString()],
    });

    return {
      message: 'Token refreshed successfully',
      accessToken: newAccessToken,
      refreshToken: newRefreshToken,
    };
  },
  { body: t.Object({ refreshToken: t.String() }) },
);