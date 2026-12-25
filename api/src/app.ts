import cors from 'cors';
import { config } from './config.js';
import express from 'express';
import { errorHandler } from './lib/http-error.js';
import { authRouter } from './modules/auth/auth.routes.js';
import { productsRouter } from './modules/items/products.routes.js';
import { ledgerRouter } from './modules/ledger/ledger.routes.js';
import { transfersRouter } from './modules/transfers/transfers.routes.js';
import { unitsRouter } from './modules/units/units.routes.js';
import { cuttingRouter } from './modules/cutting/cutting.routes.js';
import { regradesRouter } from './modules/grades/regrades.routes.js';
import { reportsRouter } from './modules/reports/reports.routes.js';
import { importsRouter } from './modules/loader/import.routes.js';
import { healthRouter } from './routes/health.js';

export function createApp() {
  const app = express();

  app.use(cors({ origin: config.webOrigin }));
  app.use(express.json());

  const v1 = express.Router();

  v1.use(healthRouter);
  v1.use(authRouter);
  v1.use(productsRouter);
  v1.use(unitsRouter);
  v1.use(cuttingRouter);
  v1.use(regradesRouter);
  v1.use(reportsRouter);
  v1.use(importsRouter);
  v1.use(ledgerRouter);
  v1.use(transfersRouter);

  app.use('/api/v1', v1);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);

  return app;
}
