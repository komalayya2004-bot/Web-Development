import type { Request } from 'express';
import { z } from 'zod';
import { HttpError } from '../../lib/http-error.js';
import { prisma } from '../../lib/prisma.js';

export interface RequestContext {
  companyId: string;
  userId: string;
}

const uuid = z.string().uuid();

/**
 * TEMPORARY: login is not built yet, so the caller's company and user come
 * from the x-company-id and x-user-id headers. This is the only place the
 * ledger reads identity; replace its body with the real session lookup when
 * auth lands. See docs/decision-log.md.
 *
 * Throws 401 when a header is missing or malformed, or when the user does not
 * belong to the company.
 */
export async function getRequestContext(req: Request): Promise<RequestContext> {
  const companyId = uuid.safeParse(req.header('x-company-id'));
  const userId = uuid.safeParse(req.header('x-user-id'));
  if (!companyId.success || !userId.success) {
    throw new HttpError(401, 'Unauthenticated');
  }

  const user = await prisma.user.findFirst({
    where: { id: userId.data, companyId: companyId.data },
    select: { id: true },
  });
  if (!user) {
    throw new HttpError(401, 'Unauthenticated');
  }

  return { companyId: companyId.data, userId: userId.data };
}
