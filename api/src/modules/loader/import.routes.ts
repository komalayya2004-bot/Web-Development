import { Router } from 'express';
import { HttpError } from '../../lib/http-error.js';
import { getRequestContext } from '../auth/request-context.js';
import { enqueueImport } from '../../workers/import.worker.js';
import { createRun, failRun, getReport, getRun, reportCsv, reportQuerySchema } from './import.service.js';

export const importsRouter = Router();

// Starts an import of a file in the data folder (ADMIN only). 202 { runId }; the queue worker runs it.
importsRouter.post('/imports', async (req, res) => {
  const ctx = await getRequestContext(req);
  const run = await createRun(ctx, req.body ?? {});
  try {
    await enqueueImport(run.id);
  } catch (err) {
    console.error('[import] could not queue run', run.id, err);
    await failRun(run.id, 'The import could not be queued');
    throw new HttpError(503, 'The import could not be queued; try again');
  }
  res.status(202).json({ runId: run.id });
});

// Status and totals of one run.
importsRouter.get('/imports/:id', async (req, res) => {
  const ctx = await getRequestContext(req);
  res.json(await getRun(ctx, req.params.id));
});

// Row-by-row report. ?format=csv downloads it as CSV.
importsRouter.get('/imports/:id/report', async (req, res) => {
  const ctx = await getRequestContext(req);
  const { format } = reportQuerySchema.parse(req.query);
  const { run, rows } = await getReport(ctx, req.params.id);
  if (format === 'csv') {
    res
      .type('text/csv')
      .set('Content-Disposition', `attachment; filename="import-${run.id}.csv"`)
      .send(reportCsv(rows));
    return;
  }
  res.json({ run, rows });
});
