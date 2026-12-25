import { createServer } from 'node:http';
import { Server as SocketServer } from 'socket.io';
import { createApp } from './app.js';
import { config } from './config.js';
import { prisma } from './lib/prisma.js';
import { redis } from './lib/redis.js';
import { closeImportQueues, startImportWorker } from './workers/import.worker.js';

const app = createApp();
const httpServer = createServer(app);

// Socket.io lives under /api/v1 too, so the web dev proxy for /api covers it.
const io = new SocketServer(httpServer, {
  path: '/api/v1/socket.io',
  cors: { origin: config.webOrigin },
});

io.on('connection', (socket) => {
  console.log(`[socket] connected ${socket.id}`);
  socket.on('disconnect', () => console.log(`[socket] disconnected ${socket.id}`));
});

// Runs queued data imports in this process.
const importWorker = startImportWorker();

httpServer.listen(config.port, () => {
  console.log(`StockRoom API listening on http://localhost:${config.port}`);
});

async function shutdown(signal: string) {
  console.log(`Received ${signal}, shutting down`);
  io.close();
  httpServer.close();
  await importWorker.close();
  await closeImportQueues();
  await Promise.allSettled([prisma.$disconnect(), redis.quit()]);
  process.exit(0);
}

process.on('SIGINT', () => void shutdown('SIGINT'));
process.on('SIGTERM', () => void shutdown('SIGTERM'));
