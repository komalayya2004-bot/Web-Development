import { Router } from 'express';
import { getRequestContext } from '../auth/request-context.js';
import { regrade, regradeSchema } from './regrades.service.js';

export const regradesRouter = Router();

// Regrade GOOD -> SECONDS/SCRAP or SECONDS -> SCRAP. Above the rule 7 limit, ADMIN only.
regradesRouter.post('/regrades', async (req, res) => {
  const ctx = await getRequestContext(req);
  const input = regradeSchema.parse(req.body);
  res.status(201).json(await regrade(ctx, input));
});
