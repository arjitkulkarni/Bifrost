import { randomUUID } from 'node:crypto';
import express, { type ErrorRequestHandler, type Express } from 'express';
import cookieParser from 'cookie-parser';
import cors from 'cors';
import helmet from 'helmet';
import mongoose from 'mongoose';
import { pinoHttp } from 'pino-http';
import type { MetaDTO } from '@bifrost/shared';
import { getConfig } from './config/env';
import { providers } from './context';
import { connectDatabase, databaseState } from './db/connect';
import { serviceUnavailable } from './lib/errors';
import { logger } from './lib/logger';
import { authenticate, csrfProtection, sameOrganization } from './middleware/auth';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';
import { apiRateLimit, authRateLimit, refusedRateLimit } from './middleware/rateLimit';
import { openApiDocument } from './docs/openapi';
import { authRouter } from './modules/auth/routes';
import { orgsRouter } from './modules/orgs/routes';
import { projectsRouter } from './modules/projects/routes';
import { serverToken } from './modules/integrations/access';
import { integrationsRouter } from './modules/integrations/routes';
import { auditRouter } from './modules/audit/routes';
import { apiKeysRouter } from './modules/apiKeys/routes';
import { webhooksRouter } from './modules/webhooks/routes';
import { automationsRouter } from './modules/automations/routes';
import { graphRouter } from './modules/graph/routes';
import { pullRequestsRouter } from './modules/pullRequests/routes';
import { aiRouter } from './modules/ai/routes';
import { releasesRouter } from './modules/releases/routes';
import { analyticsRouter } from './modules/analytics/routes';
import { jobsRouter } from './modules/jobs/routes';

export const API_VERSION = '1.0.0';

/**
 * Builds the Express application. No side effects beyond construction: database connection is
 * established lazily per request (cached), so the same app works as a long-running server, a
 * Vercel function and a supertest target.
 *
 * Route map (all JSON, all under /api/v1):
 *   /auth            register, login, refresh, logout, me, switch-org
 *   /org             organisation, settings, members
 *   /projects        projects, repositories, components, risk policy
 *   /projects/:id/graph            dependency graph + sync
 *   /integrations    GitHub / Vercel / xAI connection status and tokens
 *   /pull-requests   list, report, evidence, timeline, approvals, re-run, manual analysis
 *   /pull-requests/:id/ai          AI explanation (Grok) + regenerate
 *   /releases        releases, deployments, outcomes
 *   /analytics       overview metrics and risk calibration
 *   /automations     outbound webhooks (n8n) + deliveries
 *   /api-keys        machine credentials for automations
 *   /audit           hash-chained audit log + verification
 *   /jobs            queue health + sweep (n8n / cron)
 *   /webhooks/github inbound GitHub webhooks (HMAC verified, raw body)
 */
export function createApp(): Express {
  const { corsOrigins } = getConfig();
  const app = express();

  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.set('etag', false);

  app.use(
    helmet({
      contentSecurityPolicy: { directives: { defaultSrc: ["'none'"], frameAncestors: ["'none'"] } },
      crossOriginResourcePolicy: { policy: 'same-origin' },
    }),
  );
  app.use(
    cors({
      origin: (origin, cb) => cb(null, !origin || corsOrigins.includes(origin)),
      credentials: true,
      allowedHeaders: [
        'Content-Type',
        'Authorization',
        'X-Bifrost-CSRF',
        'X-Bifrost-Organization',
        'X-Request-Id',
      ],
      exposedHeaders: ['Retry-After', 'X-Request-Id'],
      methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'],
      maxAge: 600,
    }),
  );

  app.use((req, res, next) => {
    const incoming = req.get('x-request-id');
    req.requestId = incoming && /^[\w-]{8,64}$/.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', req.requestId);
    next();
  });
  app.use(
    pinoHttp({
      logger,
      genReqId: (req) => (req as express.Request).requestId ?? randomUUID(),
      autoLogging: { ignore: (req) => req.url === '/api/health' },
      customLogLevel: (_req, res, err) =>
        err || res.statusCode >= 500 ? 'error' : res.statusCode >= 400 ? 'warn' : 'info',
      serializers: {
        // Without the query: people paste all sorts of things into a search field, tokens included.
        req: (req: { method: string; url: string; id: string }) => ({
          method: req.method,
          url: req.url.split('?')[0],
          id: req.id,
        }),
        res: (res: { statusCode: number }) => ({ statusCode: res.statusCode }),
      },
    }),
  );

  // Probes and documentation, open to everybody.
  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok', version: API_VERSION, time: new Date().toISOString() });
  });
  app.get('/api/ready', async (_req, res) => {
    const ready = await databaseAnswers(2_000);
    res.status(ready ? 200 : 503).json({
      status: ready ? 'ready' : 'not_ready',
      database: ready ? 'connected' : databaseState(),
    });
  });
  app.get('/api/openapi.json', (_req, res) => {
    res.json(openApiDocument);
  });
  app.get('/api/docs', (_req, res) => {
    // Swagger UI from a pinned CDN build; CSP for this page only allows that origin.
    res.setHeader(
      'Content-Security-Policy',
      "default-src 'none'; script-src https://cdn.jsdelivr.net 'sha256-JtEnBBYXm+0pvFVYTXjohMAn7EzkaE792hfML1bbzCE='; style-src https://cdn.jsdelivr.net 'unsafe-inline'; img-src 'self' data: https://cdn.jsdelivr.net; connect-src 'self'; frame-ancestors 'none'",
    );
    res.type('html').send(SWAGGER_HTML);
  });

  // Every /api/v1 route needs the database, and no answer belongs in a cache: they are about one
  // organisation, and the next person on the same browser may belong to another.
  app.use('/api/v1', async (_req, res, next) => {
    res.setHeader('Cache-Control', 'no-store');
    // Half of the ten seconds that GitHub waits for an answer, so an event that arrives during a
    // short interruption can still be stored. It is not sent a second time.
    if (!(await databaseAnswers(5_000))) throw databaseUnavailable();
    next();
  });

  // Inbound webhooks: raw body (HMAC is computed over exact bytes), no cookies, no CSRF. A signed
  // event is never turned away by a rate limit, because GitHub does not send it a second time.
  app.use('/api/v1/webhooks', express.raw({ type: () => true, limit: '5mb' }), webhooksRouter);

  // The body is read before the caller is looked up. The other way round, somebody could open a
  // request, lose access, and then finish the request with the rights they had at its beginning.
  app.use(express.json({ limit: '1mb' }));
  app.use(cookieParser());
  app.use('/api/v1', authenticate, refusedRateLimit, apiRateLimit, csrfProtection);

  app.get('/api/v1/meta', async (req, res) => {
    const cfg = getConfig();
    const organizationId = req.auth?.organizationId;
    const offers = async (provider: 'github' | 'vercel') =>
      organizationId ? (await serverToken(provider, organizationId)) !== null : false;
    const [githubServerToken, vercelServerToken] = await Promise.all([
      offers('github'),
      offers('vercel'),
    ]);
    const meta: MetaDTO = {
      version: API_VERSION,
      environment: cfg.NODE_ENV,
      features: {
        grokConfigured: providers().ai().isConfigured(),
        githubServerToken,
        vercelServerToken,
        localRepositories: cfg.ALLOW_LOCAL_REPOS,
        localRunner: cfg.ALLOW_LOCAL_RUNNER,
        inMemoryDatabase: cfg.MONGODB_URI === 'memory',
        workerMode: cfg.WORKER_MODE,
      },
    };
    res.json(meta);
  });

  app.use('/api/v1/auth', authRateLimit, authRouter);
  app.use('/api/v1', sameOrganization);
  app.use('/api/v1/org', orgsRouter);
  app.use('/api/v1/projects', graphRouter);
  app.use('/api/v1/projects', projectsRouter);
  app.use('/api/v1/integrations', integrationsRouter);
  app.use('/api/v1/pull-requests', aiRouter);
  app.use('/api/v1/pull-requests', pullRequestsRouter);
  app.use('/api/v1/releases', releasesRouter);
  app.use('/api/v1/analytics', analyticsRouter);
  app.use('/api/v1/automations', automationsRouter);
  app.use('/api/v1/api-keys', apiKeysRouter);
  app.use('/api/v1/audit', auditRouter);
  app.use('/api/v1/jobs', jobsRouter);

  app.use(notFoundHandler);
  app.use(databaseLost);
  app.use(errorHandler);
  return app;
}

const databaseUnavailable = () =>
  serviceUnavailable('The database cannot be reached at the moment. Try again shortly.');

/**
 * Whether the database can be used, if necessary after waiting for it. With a live connection nobody
 * is asked. Without one the database may be gone, or this process was asleep (serverless hosts
 * freeze it between two requests) and only missed the heartbeats, and a question is the one way to
 * tell. The driver waits for a server that is coming back, for longer than a caller should.
 */
async function databaseAnswers(waitMs: number): Promise<boolean> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const { connection } = await connectDatabase();
    if (databaseState() === 'connected') return true;
    const ask = () => connection.getClient().db().command({ ping: 1 });
    const tooLate = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error(`no answer within ${waitMs} ms`)), waitMs);
    });
    // Twice, because after a sleep the first question may go out on a connection that is dead.
    await Promise.race([ask().catch(ask), tooLate]);
    return true;
  } catch (err) {
    logger.error({ err }, 'database not reachable');
    return false;
  } finally {
    clearTimeout(timer);
  }
}

/** A connection that breaks during a request is an outage and not a bug, and the caller may retry. */
const databaseLost: ErrorRequestHandler = (err, req, _res, next) => {
  const { MongoNetworkError, MongoServerSelectionError } = mongoose.mongo;
  if (!(err instanceof MongoNetworkError || err instanceof MongoServerSelectionError)) {
    next(err);
    return;
  }
  logger.error({ err, requestId: req.requestId }, 'database lost during a request');
  next(databaseUnavailable());
};

const SWAGGER_INIT = `window.ui=SwaggerUIBundle({url:'/api/openapi.json',dom_id:'#swagger',deepLinking:true,withCredentials:true});`;
const SWAGGER_HTML = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>Bifröst API</title>
<meta name="viewport" content="width=device-width,initial-scale=1">
<link rel="stylesheet" href="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui.css">
</head><body><div id="swagger"></div>
<script src="https://cdn.jsdelivr.net/npm/swagger-ui-dist@5.36.0/swagger-ui-bundle.js" crossorigin="anonymous"></script>
<script>${SWAGGER_INIT}</script>
</body></html>`;
