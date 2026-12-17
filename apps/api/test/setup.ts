import { afterAll, beforeAll } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { registerDefaultProviders, resetProviders } from '../src/context';
import { connectDatabase, disconnectDatabase } from '../src/db/connect';
import { drainBackground } from '../src/lib/background';
import { createFakes, providersFromFakes, type Fakes } from './fakes';

/**
 * Global test setup (one per test file — vitest `pool: forks`).
 *  - Configuration is pinned: in-memory MongoDB, no external credentials (a developer's real
 *    XAI/GitHub/Vercel keys in .env are deliberately blanked so tests never call real services),
 *    jobs are not drained automatically (tests drive the queue explicitly).
 *  - Every external boundary is replaced by an in-memory fake (test/fakes.ts).
 */
setConfigForTests({
  MONGODB_URI: 'memory',
  MONGODB_DB_NAME: 'bifrost-test',
  LOG_LEVEL: 'silent',
  WORKER_MODE: 'off',
  ALLOW_LOCAL_REPOS: 'true',
  ALLOW_LOCAL_RUNNER: 'true',
  APP_URL: 'http://localhost:5173',
  PUBLIC_API_URL: 'http://localhost:4000',
  XAI_API_KEY: undefined,
  GITHUB_TOKEN: undefined,
  GITHUB_WEBHOOK_SECRET: undefined,
  VERCEL_TOKEN: undefined,
  VERCEL_TEAM_ID: undefined,
  SERVER_TOKEN_ORGS: undefined,
  RATE_LIMIT_ENABLED: 'false',
  JWT_ACCESS_SECRET: 'test-jwt-secret-0123456789abcdef0123456789abcdef',
  ENCRYPTION_KEY: 'a'.repeat(64),
});

export let fakes: Fakes = createFakes();

/** Fresh fakes for a test (call in beforeEach when a test scripts provider behaviour). */
export function resetFakes(): Fakes {
  fakes = createFakes();
  resetProviders();
  registerDefaultProviders(providersFromFakes(fakes));
  return fakes;
}

resetFakes();

beforeAll(async () => {
  await connectDatabase();
});

afterAll(async () => {
  await drainBackground(5_000);
  await disconnectDatabase();
});
