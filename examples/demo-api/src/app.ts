/**
 * Express application factory. Kept free of side effects (no listen, no database connection)
 * so it can be mounted by server.ts or exercised directly in integration tests.
 */
import express, { type ErrorRequestHandler } from 'express';
import { usersRouter } from './routes/users.ts';

export function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

  app.use('/api/users', usersRouter);

  app.use((_req, res) => {
    res.status(404).json({ error: { code: 'not_found', message: 'Route not found' } });
  });

  const onError: ErrorRequestHandler = (err, _req, res, _next) => {
    console.error(err);
    res.status(500).json({ error: { code: 'internal', message: 'Internal server error' } });
  };
  app.use(onError);

  return app;
}
