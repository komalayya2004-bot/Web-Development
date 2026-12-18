import { UserRole } from '@prisma/client';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { config } from '../../config.js';
import { HttpError } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';

const BCRYPT_COST = 10;
const TOKEN_TTL = '12h';
const JWT_ALGORITHM = 'HS256';

// Compared against when the email is unknown, so a wrong email takes as long
// as a wrong password and the two cannot be told apart.
const DUMMY_HASH = bcrypt.hashSync('not-a-real-password', BCRYPT_COST);

const tokenPayloadSchema = z.object({
  userId: z.string().uuid(),
  companyId: z.string().uuid(),
  role: z.nativeEnum(UserRole),
});

export type TokenPayload = z.infer<typeof tokenPayloadSchema>;

export interface LoginResult {
  token: string;
  user: { id: string; name: string; role: UserRole; siteIds: string[] };
}

export const invalidCredentials = () => new HttpError(401, 'Invalid email or password');

export function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

export function signToken(payload: TokenPayload): string {
  return jwt.sign(payload, config.jwtSecret, { algorithm: JWT_ALGORITHM, expiresIn: TOKEN_TTL });
}

/** Returns the payload of a valid, unexpired token, or null. */
export function verifyToken(token: string): TokenPayload | null {
  try {
    const decoded = jwt.verify(token, config.jwtSecret, { algorithms: [JWT_ALGORITHM] });
    const payload = tokenPayloadSchema.safeParse(decoded);
    return payload.success ? payload.data : null;
  } catch {
    return null;
  }
}

export async function login(email: string, password: string): Promise<LoginResult> {
  const user = await prisma.user.findUnique({
    where: { email: email.trim().toLowerCase() },
    select: {
      id: true,
      companyId: true,
      name: true,
      role: true,
      active: true,
      passwordHash: true,
      sites: { select: { siteId: true }, orderBy: { siteId: 'asc' } },
    },
  });

  const passwordOk = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);
  if (!user || !passwordOk || !user.active) {
    throw invalidCredentials();
  }

  return {
    token: signToken({ userId: user.id, companyId: user.companyId, role: user.role }),
    user: { id: user.id, name: user.name, role: user.role, siteIds: user.sites.map((s) => s.siteId) },
  };
}
