import cors from 'cors';
import { config } from './config.js';
import express from 'express';
import { healthRouter } from './routes/health.js';

export function createApp() {
  const app = express();

  app.use(cors({ origin: config.webOrigin }));
  app.use(express.json());

  const v1 = express.Router();
  v1.use(healthRouter);
  app.use('/api/v1', v1);

  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'Not found' });
  });

  return app;
}
