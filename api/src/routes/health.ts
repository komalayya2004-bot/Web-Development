import { Router } from 'express';
import { prisma } from '../lib/prisma.js';
import { redis } from '../lib/redis.js';

const CHECK_TIMEOUT_MS = 2000;

function withTimeout<T>(promise: Promise<T>, label: string): Promise<T> {
  return Promise.race([
    promise,
    new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`${label} check timed out`)), CHECK_TIMEOUT_MS).unref(),
    ),
  ]);
}

async function checkDatabase(): Promise<void> {
  await withTimeout(prisma.$queryRaw`SELECT 1`, 'database');
}

async function checkRedis(): Promise<void> {
  await withTimeout(redis.ping(), 'redis');
}

export const healthRouter = Router();

healthRouter.get('/health', async (_req, res) => {
  const [database, cache] = await Promise.allSettled([checkDatabase(), checkRedis()]);

  if (database.status === 'fulfilled' && cache.status === 'fulfilled') {
    res.json({ status: 'ok' });
    return;
  }

  res.status(503).json({
    status: 'error',
    database: database.status === 'fulfilled' ? 'ok' : 'down',
    redis: cache.status === 'fulfilled' ? 'ok' : 'down',
  });
});
