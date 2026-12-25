import { UserRole } from '@prisma/client';
import { Router } from 'express';
import { HttpError } from '../../lib/http-error.js';
import { getRequestContext } from '../auth/request-context.js';
import { secondsScrapStatement, statementCsv, statementQuerySchema } from './seconds-scrap.service.js';

/** Roles that may read the seconds and scrap statement. */
const STATEMENT_READERS: ReadonlySet<UserRole> = new Set([UserRole.ADMIN, UserRole.GENERAL_MANAGER, UserRole.VIEWER]);

export const reportsRouter = Router();

// Seconds and scrap statement as at the end of ?date=YYYY-MM-DD (default today, IST). ?format=csv for CSV.
reportsRouter.get('/reports/seconds-scrap', async (req, res) => {
  const ctx = await getRequestContext(req);
  if (!STATEMENT_READERS.has(ctx.role)) throw new HttpError(403, 'Not allowed to read this report');
  const { date, format } = statementQuerySchema.parse(req.query);
  const statement = await secondsScrapStatement(ctx, date);
  if (format === 'csv') {
    res
      .type('text/csv')
      .set('Content-Disposition', `attachment; filename="seconds-scrap-${statement.date}.csv"`)
      .send(statementCsv(statement));
    return;
  }
  res.json(statement);
});
