
import { Router } from 'express';
import { z } from 'zod';
import { getRequestContext } from '../auth/request-context.js';
import { createCount, approveCount } from './counts.service.js';
import { notFound } from '../../lib/http-error.js';

export const countsRouter = Router();

const createCountSchema = z.object({
  itemId: z.string().uuid(),
  siteId: z.string().uuid(),
  countedQuantity: z.number().finite().min(0).max(1e15)
    .refine((v) => Math.abs(v * 1000 - Math.round(v * 1000)) < 1e-6),
}).strict();

countsRouter.post('/counts', async (req, res) => {
  const ctx = await getRequestContext(req);
  const input = createCountSchema.parse(req.body);
  const count = await createCount(ctx, input);
  res.status(201).json(count);
});

countsRouter.post('/counts/:id/approve', async (req, res) => {
  const ctx = await getRequestContext(req);
  const id = z.string().uuid().safeParse(req.params.id);

  if (!id.success) throw notFound();

  const count = await approveCount(ctx, id.data);
  res.json(count);
});
