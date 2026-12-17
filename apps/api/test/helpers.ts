import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import type { Express } from 'express';
import { DEFAULT_RISK_POLICY, type Role } from '@bifrost/shared';
import { createApp } from '../src/app';
import { Membership, Organization, Project, Repository, User } from '../src/db/models';
import { encryptSecret, hashPassword, randomToken } from '../src/lib/crypto';
import {
  ACCESS_COOKIE,
  CSRF_COOKIE,
  CSRF_HEADER,
  signAccessToken,
} from '../src/modules/auth/tokens';
import { drainJobs } from '../src/jobs/queue';

/**
 * Test helpers. `loginAs` creates users/orgs directly in MongoDB and mints a session cookie, so
 * route tests do not depend on the auth endpoints. `client` wraps supertest and attaches the
 * session cookie and CSRF header to every request.
 */

let cachedApp: Express | null = null;
export const testApp = (): Express => (cachedApp ??= createApp());

export async function resetDatabase(): Promise<void> {
  const collections = await mongoose.connection.db!.collections();
  await Promise.all(collections.map((c) => c.deleteMany({})));
}

export interface TestSession {
  userId: Types.ObjectId;
  organizationId: Types.ObjectId;
  role: Role;
  email: string;
  cookie: string;
  csrf: string;
}

let seq = 0;

/** Create (or reuse) an organisation and a user with `role` in it, and return a session. */
export async function loginAs(
  role: Role = 'owner',
  opts: { organizationId?: Types.ObjectId; email?: string; name?: string } = {},
): Promise<TestSession> {
  seq++;
  const email = opts.email ?? `user${seq}-${randomToken(4).toLowerCase()}@example.test`;
  const user = await User.create({
    name: opts.name ?? `Test User ${seq}`,
    email,
    passwordHash: await hashPassword('correct-horse-9'),
  });
  let organizationId = opts.organizationId;
  if (!organizationId) {
    const org = await Organization.create({
      name: `Org ${seq}`,
      slug: `org-${seq}-${randomToken(3).toLowerCase()}`,
      createdBy: user._id,
    });
    organizationId = org._id;
  }
  await Membership.create({ organizationId, userId: user._id, role });
  const csrf = randomToken(16);
  const access = signAccessToken({
    sub: String(user._id),
    org: String(organizationId),
    sid: randomToken(8),
  });
  return {
    userId: user._id,
    organizationId,
    role,
    email,
    csrf,
    cookie: `${ACCESS_COOKIE}=${access}; ${CSRF_COOKIE}=${csrf}`,
  };
}

/** supertest wrapper bound to a session (or anonymous when `session` is null). */
export function client(session: TestSession | null, app: Express = testApp()) {
  const wrap = (t: request.Test) =>
    session ? t.set('Cookie', session.cookie).set(CSRF_HEADER, session.csrf) : t;
  return {
    get: (url: string) => wrap(request(app).get(url)),
    post: (url: string, body?: object) => wrap(request(app).post(url)).send(body ?? {}),
    put: (url: string, body?: object) => wrap(request(app).put(url)).send(body ?? {}),
    patch: (url: string, body?: object) => wrap(request(app).patch(url)).send(body ?? {}),
    delete: (url: string) => wrap(request(app).delete(url)),
  };
}

/** Insert a project with the default risk policy. */
export async function createProjectFixture(session: TestSession, name = 'Checkout Platform') {
  return Project.create({
    organizationId: session.organizationId,
    name,
    slug: `${name.toLowerCase().replace(/[^a-z0-9]+/g, '-')}-${randomToken(3).toLowerCase()}`,
    description: '',
    policy: DEFAULT_RISK_POLICY,
    createdBy: session.userId,
  });
}

/** Insert a repository row (no provider calls). `webhookSecret` is stored encrypted. */
export async function createRepositoryFixture(
  session: TestSession,
  projectId: Types.ObjectId,
  input: {
    fullName: string;
    provider?: 'github' | 'local';
    hookId?: number;
    webhookSecret?: string;
    githubRepoId?: number;
    localPath?: string;
  },
) {
  const [owner, name] = input.fullName.split('/') as [string, string];
  return Repository.create({
    organizationId: session.organizationId,
    projectId,
    provider: input.provider ?? 'github',
    repoKey: input.fullName,
    fullName: input.fullName,
    owner,
    name,
    defaultBranch: 'main',
    githubRepoId: input.githubRepoId ?? null,
    localPath: input.localPath ?? null,
    webhook: {
      hookId: input.hookId ?? null,
      secretEnc: input.webhookSecret ? encryptSecret(input.webhookSecret) : null,
      status: input.hookId ? 'active' : 'not_applicable',
      lastDeliveryAt: null,
      lastError: null,
    },
    config: { status: 'unknown', issues: [], raw: null, fetchedSha: null },
    runner: {
      mode: input.provider === 'local' ? 'local' : 'github_actions',
      workflowFile: 'bifrost-validate.yml',
    },
  });
}

/** Run queued jobs until the queue is idle (bounded). Requires job handlers to be registered. */
export async function runJobsUntilIdle(maxRounds = 50): Promise<number> {
  let total = 0;
  for (let i = 0; i < maxRounds; i++) {
    const n = await drainJobs({ maxMs: 30_000 });
    total += n;
    if (n === 0) break;
  }
  return total;
}

/** Load every job handler (pipeline, AI, GitHub publish, outbound delivery). */
export async function loadAllJobHandlers(): Promise<void> {
  await import('../src/jobs/handlers');
}
