import { Router, type RequestHandler } from 'express';
import { z } from 'zod';
import { notFound } from '../../lib/http-error.js';
import { createMovementSchema, listMovementsQuerySchema, stockQuerySchema } from './ledger.schemas.js';
import { createMovement, getMovement, getStock, listMovements } from './ledger.service.js';
import { getRequestContext } from '../auth/request-context.js';

const IMMUTABLE_MESSAGE = 'Movements cannot be changed. Post a reversal instead.';

const rejectChange =
  (allow: string): RequestHandler =>
  (_req, res) => {
    res.set('Allow', allow).status(405).json({ error: IMMUTABLE_MESSAGE });
  };

export const ledgerRouter = Router();

ledgerRouter
  .route('/movements')
  .post(async (req, res) => {
    const ctx = await getRequestContext(req);
    const input = createMovementSchema.parse(req.body);
    res.status(201).json(await createMovement(ctx, input));
  })
  .get(async (req, res) => {
    const ctx = await getRequestContext(req);
    const query = listMovementsQuerySchema.parse(req.query);
    res.json(await listMovements(ctx, query));
  })
  .put(rejectChange('GET, POST'))
  .patch(rejectChange('GET, POST'))
  .delete(rejectChange('GET, POST'));

ledgerRouter
  .route('/movements/:id')
  .get(async (req, res) => {
    const ctx = await getRequestContext(req);
    const id = z.string().uuid().safeParse(req.params.id);
    if (!id.success) throw notFound();
    res.json(await getMovement(ctx, id.data));
  })
  .put(rejectChange('GET'))
  .patch(rejectChange('GET'))
  .delete(rejectChange('GET'));

// Fixed address required by the client: GET /api/v1/stock?productId=
ledgerRouter.get('/stock', async (req, res) => {
  const ctx = await getRequestContext(req);
  const { productId, unit } = stockQuerySchema.parse(req.query);
  res.json(await getStock(ctx, productId, unit));
});
