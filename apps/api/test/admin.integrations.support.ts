import { afterEach, beforeEach, expect, vi } from 'vitest';
import { z } from 'zod';
import type { IntegrationDTO } from '@bifrost/shared';
import { setConfigForTests } from '../src/config/env';
import { IntegrationConfig } from '../src/db/models';
import { drainBackground } from '../src/lib/background';
import { upstreamError } from '../src/lib/errors';
import { integrationDto } from './admin.support';
import { client, resetDatabase, type TestSession } from './helpers';
import { fakes, resetFakes } from './setup';

/** Shared by the tests of the integrations. */

export const URL = '/api/v1/integrations';
export const GITHUB_TOKEN = `ghp_${'a1B2c3D4e5'.repeat(3)}WXYZ42`;
export const VERCEL_TOKEN = 'vercelTokenWithoutPrefix9876';

/** The errors of the gateways, as the real ones throw them. */
export const github = (status: number, message = 'Bad credentials') =>
  upstreamError('github', `get authenticated user failed (HTTP ${status}): ${message}`, { status });
export const vercel = (status: number, message = 'Not authorized') =>
  upstreamError('vercel', `get project failed (HTTP ${status}): ${message}`, { status });

/** One entry of the list, checked against the contract. */
export async function status(session: TestSession, provider: IntegrationDTO['provider']) {
  const res = await client(session).get(URL);
  expect(res.status).toBe(200);
  return z
    .array(integrationDto)
    .parse(res.body)
    .find((i) => i.provider === provider)!;
}

export const stored = (session: TestSession, provider: 'github' | 'vercel') =>
  IntegrationConfig.findOne({ organizationId: session.organizationId, provider })
    .select('+tokenEnc')
    .lean();

/** Moves the clock, so that the last check counts as old. */
export const later = (minutes: number) => {
  fakes.now = new Date(Date.now() + minutes * 60_000);
};

/** Empties the database and puts every setting back that one of these tests may change. */
export function cleanUpAroundEachTest() {
  beforeEach(async () => {
    await resetDatabase();
    resetFakes();
  });
  afterEach(async () => {
    vi.restoreAllMocks();
    await drainBackground(5_000);
    setConfigForTests({
      NODE_ENV: 'test',
      MONGODB_URI: 'memory',
      ALLOW_LOCAL_REPOS: 'true',
      ALLOW_LOCAL_RUNNER: 'true',
      GITHUB_TOKEN: undefined,
      VERCEL_TOKEN: undefined,
      VERCEL_TEAM_ID: undefined,
      SERVER_TOKEN_ORGS: undefined,
      ENCRYPTION_KEY: 'a'.repeat(64),
    });
  });
}
