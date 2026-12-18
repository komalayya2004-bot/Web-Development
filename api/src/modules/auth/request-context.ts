import type { UserRole } from '@prisma/client';
import type { Request } from 'express';
import { HttpError } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';
import { verifyToken } from './auth.service.js';

export interface RequestContext {
  companyId: string;
  userId: string;
  role: UserRole;
}

const unauthenticated = () => new HttpError(401, 'Unauthenticated');

/**
 * The caller's identity, from "Authorization: Bearer <token>" (issued by
 * POST /api/v1/auth/login). The user is re-loaded on every request, so a
 * deactivated user is locked out at once even with an unexpired token, and the
 * role comes from the database, not the token.
 *
 * Throws 401 when the header is missing, the token is invalid or expired, or
 * the user is inactive or no longer in the token's company.
 */
export async function getRequestContext(req: Request): Promise<RequestContext> {
  const match = /^Bearer (\S+)$/i.exec(req.header('authorization') ?? '');
  const payload = match ? verifyToken(match[1]) : null;
  if (!payload) throw unauthenticated();

  const user = await prisma.user.findFirst({
    where: { id: payload.userId, companyId: payload.companyId, active: true },
    select: { id: true, companyId: true, role: true },
  });
  if (!user) throw unauthenticated();

  return { companyId: user.companyId, userId: user.id, role: user.role };
}
