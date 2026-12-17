import mongoose from 'mongoose';
import { getConfig } from '../config/env';
import { logger } from '../lib/logger';

/**
 * MongoDB connection management.
 *
 * Serverless functions are re-used across invocations, so the connection promise is cached on
 * `globalThis` and shared by every request in the instance. `MONGODB_URI=memory` starts an
 * in-process MongoDB (mongodb-memory-server) for local development and tests; it is rejected
 * in production by the configuration loader.
 */

interface MongoCache {
  promise: Promise<typeof mongoose> | null;
  memoryServer: { stop(): Promise<unknown>; getUri(): string } | null;
}
const g = globalThis as unknown as { __bifrostMongo?: MongoCache };
const cache: MongoCache = (g.__bifrostMongo ??= { promise: null, memoryServer: null });

mongoose.set('strictQuery', true);

async function resolveUri(): Promise<string> {
  const cfg = getConfig();
  if (cfg.MONGODB_URI !== 'memory') return cfg.MONGODB_URI;
  const { MongoMemoryServer } = await import('mongodb-memory-server-core');
  const server = await MongoMemoryServer.create({ instance: { dbName: cfg.MONGODB_DB_NAME } });
  cache.memoryServer = server;
  if (!cfg.isTest)
    logger.warn(
      'Using an in-memory MongoDB — data is lost on restart. Set MONGODB_URI to persist.',
    );
  return server.getUri();
}

export function connectDatabase(): Promise<typeof mongoose> {
  if (!cache.promise) {
    const cfg = getConfig();
    cache.promise = resolveUri()
      .then((uri) =>
        mongoose.connect(uri, {
          dbName: cfg.MONGODB_DB_NAME,
          maxPoolSize: process.env.VERCEL ? 5 : 20,
          serverSelectionTimeoutMS: 10_000,
          autoIndex: true,
        }),
      )
      .then(async (m) => {
        // Ensure indexes exist before serving (unique constraints back idempotency and tenancy).
        await Promise.all(Object.values(m.models).map((model) => model.init()));
        logger.info({ db: cfg.MONGODB_DB_NAME }, 'MongoDB connected');
        return m;
      })
      .catch((err) => {
        cache.promise = null;
        throw err;
      });
  }
  return cache.promise;
}

export async function disconnectDatabase(): Promise<void> {
  await mongoose.disconnect();
  cache.promise = null;
  if (cache.memoryServer) {
    await cache.memoryServer.stop();
    cache.memoryServer = null;
  }
}

const READY_STATES: Record<number, string> = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting',
};
export const databaseState = (): string =>
  READY_STATES[mongoose.connection.readyState] ?? 'unknown';
