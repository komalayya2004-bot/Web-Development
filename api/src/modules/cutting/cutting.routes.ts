import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { HttpError } from '../../lib/http-error.js';
import { getRequestContext } from '../auth/request-context.js';
import { cutSchema, listOffcutsQuerySchema } from './cutting.schemas.js';
import { cut, listOffcuts } from './cutting.service.js';

/** Roles that may cut bars and pipes. */
const CUTTERS: ReadonlySet<UserRole> = new Set([UserRole.YARD_SUPERVISOR, UserRole.ADMIN]);

export const cuttingRouter = Router();

// Cut a full bar or an offcut at a yard. YARD_SUPERVISOR or ADMIN.
cuttingRouter.post('/cuts', async (req, res) => {
  const ctx = await getRequestContext(req);
  if (!CUTTERS.has(ctx.role)) throw new HttpError(403, 'Only a yard supervisor or an administrator can cut');
  const input = cutSchema.parse(req.body);
  res.status(201).json(await cut(ctx, input));
});

// AVAILABLE offcuts, at least minLengthM long, shortest first.
cuttingRouter.get('/offcuts', async (req, res) => {
  const ctx = await getRequestContext(req);
  res.json(await listOffcuts(ctx, listOffcutsQuerySchema.parse(req.query)));
});
