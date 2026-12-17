import { waitUntil } from '@vercel/functions';
import express from 'express';
import './providers/registry';
import './jobs/handlers';
import { createApp } from './app';
import { connectDatabase } from './db/connect';
import { kickWorker } from './jobs/queue';
import { keepAliveWith, runInBackground } from './lib/background';

/**
 * Vercel Function entry. `api/index.js` at the repository root re-exports this module's default
 * export; vercel.json rewrites /api/* to that function so the SPA and API share one origin
 * (first-party cookies, no CORS).
 */
keepAliveWith(waitUntil);

const LOOK_EVERY_MS = 3_000;
let lastLook = 0;

/**
 * No process polls the queue on this host, so a delayed job (a retry, the next look at a runner)
 * would wait for the next schedule. Requests take over: whoever waits for a result keeps asking
 * for it. Without any visitor it is the schedule that calls POST /jobs/sweep.
 */
function lookAfterQueue(): void {
  if (Date.now() - lastLook < LOOK_EVERY_MS) return;
  lastLook = Date.now();
  runInBackground('job-look', async () => {
    await connectDatabase();
    kickWorker();
  });
}

// An Express application and not a plain function, because Vercel leaves the body of the request
// alone only then, and the signature of a webhook is computed over the exact bytes.
const host = express();
host.disable('x-powered-by');
host.use((_req, _res, next) => {
  lookAfterQueue();
  next();
});
host.use(createApp());

export default host;
