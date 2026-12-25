// BullMQ queue and worker for data imports (POST /api/v1/imports). The job
// carries only the run id; the run row holds everything else.
import { Queue, Worker } from 'bullmq';
import { Redis } from 'ioredis';
import { config } from '../config.js';
import { redis } from '../lib/redis.js';
import { executeRun } from '../modules/loader/import.service.js';

/** IMPORT_QUEUE_NAME, else "stockroom-imports". Read on each call so tests can use their own queue. */
export const importQueueName = () => process.env.IMPORT_QUEUE_NAME ?? 'stockroom-imports';

interface ImportJob {
  runId: string;
}

const queues = new Map<string, Queue<ImportJob>>();

function importQueue(): Queue<ImportJob> {
  const name = importQueueName();
  let queue = queues.get(name);
  if (!queue) {
    queue = new Queue<ImportJob>(name, { connection: redis });
    queues.set(name, queue);
  }
  return queue;
}

/** Queues a run. One attempt: a failed import is recorded on its run, and an admin starts a new one. */
export async function enqueueImport(runId: string): Promise<void> {
  await importQueue().add('import', { runId }, { jobId: runId, attempts: 1, removeOnComplete: 1000, removeOnFail: 1000 });
}

/** Starts a worker that runs one import at a time. A worker needs its own (blocking) Redis connection. */
export function startImportWorker(): Worker<ImportJob> {
  const connection = new Redis(config.redisUrl, { maxRetriesPerRequest: null });
  const worker = new Worker<ImportJob>(importQueueName(), async (job) => void (await executeRun(job.data.runId)), {
    connection,
    concurrency: 1,
  });
  worker.on('failed', (job, err) => console.error(`[import] job ${job?.id} failed`, err));
  worker.on('closed', () => void connection.quit());
  return worker;
}

/** Closes the queues opened by enqueueImport (their shared connection is closed with redis). */
export async function closeImportQueues(): Promise<void> {
  await Promise.allSettled([...queues.values()].map((q) => q.close()));
  queues.clear();
}
