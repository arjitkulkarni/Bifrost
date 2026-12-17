import './providers/registry';
import './jobs/handlers';
import { createApp } from './app';
import { getConfig } from './config/env';
import { connectDatabase, disconnectDatabase } from './db/connect';
import { drainBackground } from './lib/background';
import { logger } from './lib/logger';
import { startPollingLoop } from './jobs/queue';
import { startMaintenance } from './modules/jobs/maintenance';
import { webAppFolder, withWebApp } from './web';

/** Long-running HTTP server (local development, containers, any non-serverless host). */
async function main() {
  const cfg = getConfig();
  if (cfg.usingDevSecrets) {
    logger.warn(
      'Using development secrets. Set JWT_ACCESS_SECRET and ENCRYPTION_KEY for real use.',
    );
  }
  await connectDatabase();

  const webApp = webAppFolder(cfg.WEB_DIST);
  const app = webApp ? withWebApp(createApp(), webApp) : createApp();
  const server = app.listen(cfg.PORT, (err?: Error) => {
    // Express reports a failure here as well, for example when the port is taken. Without this the
    // process would go on running jobs and look healthy while nobody can reach it.
    if (err) {
      logger.fatal({ err, port: cfg.PORT }, 'cannot listen');
      process.exit(1);
    }
    logger.info(
      { port: cfg.PORT, url: cfg.PUBLIC_API_URL, workerMode: cfg.WORKER_MODE, webApp },
      'Bifröst API listening',
    );
  });

  // In inline mode this process also runs due jobs (delayed retries, polls) on an interval.
  const stopPolling = cfg.WORKER_MODE === 'inline' ? startPollingLoop() : () => undefined;
  const stopMaintenance = startMaintenance();

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    stopPolling();
    stopMaintenance();
    // Requests that are being answered may finish, but a connection that stays open must not keep
    // the process alive.
    const closed = new Promise((resolve) => server.close(resolve));
    await Promise.race([closed, new Promise((resolve) => setTimeout(resolve, 10_000))]);
    await drainBackground(15_000);
    await disconnectDatabase();
    process.exit(0);
  };
  process.once('SIGINT', () => void shutdown('SIGINT'));
  process.once('SIGTERM', () => void shutdown('SIGTERM'));
}

main().catch((err) => {
  logger.fatal({ err }, 'failed to start');
  process.exit(1);
});
