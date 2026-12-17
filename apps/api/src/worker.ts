import './providers/registry';
import './jobs/handlers';
import { getConfig } from './config/env';
import { connectDatabase, disconnectDatabase } from './db/connect';
import { drainBackground } from './lib/background';
import { logger } from './lib/logger';
import { startPollingLoop, workerId } from './jobs/queue';
import { registeredJobTypes } from './jobs/registry';
import { startMaintenance } from './modules/jobs/maintenance';

/**
 * Dedicated job worker for hosts with long-running processes (Render, Fly.io, a VM).
 * Use with WORKER_MODE=external on the API so requests only enqueue.
 */
async function main() {
  const cfg = getConfig();
  await connectDatabase();
  logger.info(
    { workerId: workerId(), types: registeredJobTypes(), pollMs: cfg.WORKER_POLL_MS },
    'Bifröst worker started',
  );
  const stopPolling = startPollingLoop(cfg.WORKER_POLL_MS);
  const stopMaintenance = startMaintenance();
  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    stopPolling();
    stopMaintenance();
    // Let running jobs finish; what is left over is picked up when its lease expires.
    await drainBackground(25_000);
    await disconnectDatabase();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'worker failed to start');
  process.exit(1);
});
