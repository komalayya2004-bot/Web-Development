import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../../lib/prisma.js';
import { getRequestContext } from '../auth/request-context.js';

const MAX_RESULTS = 50;

const searchQuerySchema = z.object({
  search: z.string().trim().max(100).optional(),
});

export const productsRouter = Router();

// Fixed address required by the client: GET /api/v1/products?search=
// Active items of the caller's company whose name or code contains the search
// text (case-insensitive), sorted by name, at most 50.
productsRouter.get('/products', async (req, res) => {
  const ctx = await getRequestContext(req);
  const { search } = searchQuerySchema.parse(req.query);

  const products = await prisma.item.findMany({
    where: {
      companyId: ctx.companyId,
      active: true,
      ...(search
        ? {
            OR: [
              { name: { contains: search, mode: 'insensitive' } },
              { code: { contains: search, mode: 'insensitive' } },
            ],
          }
        : {}),
    },
    select: { id: true, code: true, name: true, baseUnit: true },
    orderBy: [{ name: 'asc' }, { code: 'asc' }],
    take: MAX_RESULTS,
  });

  res.json(products);
});
