import cors from 'cors';
import { config } from './config.js';
import express from 'express';
import { errorHandler } from './lib/http-error.js';
import { ledgerRouter } from './modules/ledger/ledger.routes.js';
import { healthRouter } from './routes/health.js';

export function createApp() {
  const app = express();

  app.use(cors({ origin: config.webOrigin }));
  app.use(express.json());

  const v1 = express.Router();
  v1.use(healthRouter);
  v1.use(ledgerRouter);
  app.use('/api/v1', v1);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  app.use(errorHandler);

  return app;
}
