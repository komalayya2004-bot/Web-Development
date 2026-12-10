import { Redis } from 'ioredis';
import { config } from '../config.js';

// maxRetriesPerRequest: null is required by BullMQ for connections it shares.
export const redis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
});

redis.on('error', (err) => {
  console.error('[redis] connection error:', err.message);
});
