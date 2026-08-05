import jsonwebtoken from 'jsonwebtoken';

const jwtSecret = process.env.JWT_SECRET;

// Lot 02-A — Garde-fou : JWT_SECRET obligatoire hors tests
if (!jwtSecret && process.env.NODE_ENV === 'production') {
  console.error('❌ FATAL: JWT_SECRET is required in production. Exiting.');
  process.exit(1);
}

const secret = jwtSecret ?? 'dev-secret-change-me';

export const createAccessToken = (user: {
  id?: string | number;
  username: string;
  email: string;
  role?: string | null;
}) =>
  jsonwebtoken.sign(
    {
      // Lot 02-A — signer avec String(user.id) et non user.email
      ...(user.id !== undefined ? { userId: String(user.id) } : {}),
      email: user.email,
      username: user.username,
      ...(user.role ? { role: user.role } : {}),
    },
    secret,
    { expiresIn: '15m' }
  );

export const createRefreshToken = (user: { email: string }) =>
  jsonwebtoken.sign(
    { email: user.email },
    secret,
    { expiresIn: '7d' }
  );

export const createVerificationToken = (user: { username: string; email: string }) =>
  jsonwebtoken.sign(
    { email: user.email, username: user.username, purpose: 'verification' },
    secret,
    { expiresIn: '24h' }
  );

export const verifyAuthToken = (authorizationHeader: string | undefined) => {
  if (!authorizationHeader?.startsWith('Bearer ')) return null;
  const token = authorizationHeader.slice('Bearer '.length);
  try {
    return jsonwebtoken.verify(token, secret) as {
      userId?: string;
      email: string;
      username: string;
      role?: string;
      purpose?: 'verification';
      iat: number;
      exp: number;
    };
  } catch {
    return null;
  }
};