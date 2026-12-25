
import { Router } from 'express';
import { notFound } from '../../lib/http-error.js';
import { getRequestContext } from '../auth/request-context.js';

import {
  dispatchTransferSchema,
  receiveTransferSchema,
  closeDiscrepancySchema,
  transferIdSchema,
  discrepancyIdSchema,
  listTransfersQuerySchema,
  listDiscrepanciesQuerySchema,
} from './transfers.schemas.js';


import {
  listTransfers,
  getTransfer,
  listDiscrepancies,
} from './transfers.read.service.js';


import {
  dispatchTransfer,
  receiveTransfer,
  closeDiscrepancy,
} from './transfers.service.js';

export const transfersRouter = Router();

// List transfers.
transfersRouter.get('/transfers', async (req, res) => {
  const ctx = await getRequestContext(req);

  const query = listTransfersQuerySchema.parse(req.query);

  const result = await listTransfers(ctx, query);

  res.status(200).json(result);
});

// List transfer discrepancies.
transfersRouter.get(
  '/transfers/discrepancies',
  async (req, res) => {
    const ctx = await getRequestContext(req);

    const query =
      listDiscrepanciesQuerySchema.parse(req.query);

    const result = await listDiscrepancies(ctx, query);

    res.status(200).json(result);
  },
);

// Retrieve a specific transfer.
transfersRouter.get('/transfers/:id', async (req, res) => {
  const ctx = await getRequestContext(req);

  const id = transferIdSchema.safeParse(req.params.id);

  if (!id.success) {
    throw notFound();
  }

  const result = await getTransfer(ctx, id.data);

  res.status(200).json(result);
});


// Dispatch stock from the source site into transit.
// POST /api/v1/transfers
transfersRouter.post('/transfers', async (req, res) => {
  const ctx = await getRequestContext(req);
  const input = dispatchTransferSchema.parse(req.body);

  const transfer = await dispatchTransfer(ctx, input);

  res.status(201).json(transfer);
});

// Receive dispatched stock at the destination site.
// POST /api/v1/transfers/:id/receive
transfersRouter.post('/transfers/:id/receive', async (req, res) => {
  const ctx = await getRequestContext(req);

  const id = transferIdSchema.safeParse(req.params.id);
  if (!id.success) throw notFound();

  const input = receiveTransferSchema.parse(req.body);

  const transfer = await receiveTransfer(ctx, id.data, input);

  res.status(200).json(transfer);
});

// General Manager approval of a confirmed transit loss.
// POST /api/v1/transfers/discrepancies/:id/close
transfersRouter.post(
  '/transfers/discrepancies/:id/close',
  async (req, res) => {
    const ctx = await getRequestContext(req);

    const id = discrepancyIdSchema.safeParse(req.params.id);
    if (!id.success) throw notFound();

    const input = closeDiscrepancySchema.parse(req.body);

    const discrepancy = await closeDiscrepancy(
      ctx,
      id.data,
      input,
    );

    res.status(200).json(discrepancy);
  },
);
