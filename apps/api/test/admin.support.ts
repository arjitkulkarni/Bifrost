import request from 'supertest';
import { expect } from 'vitest';
import { z } from 'zod';
import type { Types } from 'mongoose';
import {
  API_KEY_SCOPES,
  ROLES,
  type ApiErrorBody,
  type ApiKeyDTO,
  type ApiKeyScope,
  type AuditLogDTO,
  type AuditVerifyDTO,
  type IntegrationDTO,
  type JobsHealthDTO,
  type MemberDTO,
  type MetaDTO,
  type OrganizationDTO,
  type Role,
} from '@bifrost/shared';
import { ApiKey, AuditLog, Membership } from '../src/db/models';
import { randomToken, sha256Hex } from '../src/lib/crypto';
import { recordAudit, type AuditInput } from '../src/modules/audit/service';
import { loginAs, testApp, type TestSession } from './helpers';

/**
 * Shared by the admin tests. The schemas are strict copies of the response contracts: a field that
 * is missing, superfluous or of another type fails the test.
 */

const id = z.string().regex(/^[a-f0-9]{24}$/);
const time = z.iso.datetime();
const hash = z.string().regex(/^[a-f0-9]{64}$/);

export const organizationDto = z.strictObject({
  id,
  name: z.string(),
  slug: z.string(),
  settings: z.strictObject({
    aiEnabled: z.boolean(),
    aiModel: z.string().nullable(),
    dataRetentionDays: z.number().int(),
  }),
  createdAt: time,
}) satisfies z.ZodType<OrganizationDTO>;

export const memberDto = z.strictObject({
  userId: id,
  name: z.string(),
  email: z.email(),
  role: z.enum(ROLES),
  joinedAt: time,
}) satisfies z.ZodType<MemberDTO>;

export const integrationDto = z.strictObject({
  provider: z.enum(['github', 'vercel', 'xai']),
  status: z.enum(['connected', 'not_connected', 'error', 'env']),
  accountLabel: z.string().nullable(),
  tokenLast4: z.string().length(4).nullable(),
  connectedAt: time.nullable(),
  details: z.record(z.string(), z.unknown()),
}) satisfies z.ZodType<IntegrationDTO>;

export const apiKeyDto = z.strictObject({
  id,
  name: z.string(),
  prefix: z.string().length(12),
  scopes: z.array(z.enum(API_KEY_SCOPES)).min(1),
  lastUsedAt: time.nullable(),
  expiresAt: time.nullable(),
  createdAt: time,
}) satisfies z.ZodType<ApiKeyDTO>;

export const auditLogDto = z.strictObject({
  id,
  seq: z.number().int().positive(),
  action: z.string(),
  actor: z.strictObject({
    type: z.enum(['user', 'system', 'api_key', 'webhook']),
    id: z.string().nullable(),
    name: z.string().nullable(),
  }),
  target: z.strictObject({ type: z.string(), id: z.string().nullable() }),
  metadata: z.record(z.string(), z.unknown()),
  ip: z.string().nullable(),
  prevHash: hash,
  hash,
  createdAt: time,
}) satisfies z.ZodType<AuditLogDTO>;

export const auditVerifyDto = z.strictObject({
  valid: z.boolean(),
  checked: z.number().int(),
  firstBrokenSeq: z.number().int().nullable(),
}) satisfies z.ZodType<AuditVerifyDTO>;

export const jobsHealthDto = z.strictObject({
  queued: z.number().int(),
  running: z.number().int(),
  dead: z.number().int(),
  oldestQueuedAt: time.nullable(),
  recentFailures: z.array(
    z.strictObject({
      id,
      type: z.string(),
      attempts: z.number().int(),
      error: z.string(),
      finishedAt: time.nullable(),
    }),
  ),
}) satisfies z.ZodType<JobsHealthDTO>;

export const metaDto = z.strictObject({
  version: z.string(),
  environment: z.string(),
  features: z.strictObject({
    grokConfigured: z.boolean(),
    githubServerToken: z.boolean(),
    vercelServerToken: z.boolean(),
    localRepositories: z.boolean(),
    localRunner: z.boolean(),
    inMemoryDatabase: z.boolean(),
    workerMode: z.string(),
  }),
}) satisfies z.ZodType<MetaDTO>;

export const paginatedOf = <T extends z.ZodType>(item: T) =>
  z.strictObject({
    items: z.array(item),
    page: z.number().int(),
    pageSize: z.number().int(),
    total: z.number().int(),
    totalPages: z.number().int(),
  });

const errorDto = z.strictObject({
  error: z.strictObject({
    code: z.string(),
    message: z.string(),
    requestId: z.string().optional(),
    details: z.unknown().optional(),
  }),
}) satisfies z.ZodType<ApiErrorBody>;

/** Expects an error answer with this status and returns its message. */
export function failure(res: request.Response, status: number): string {
  expect({ status: res.status, body: res.body as unknown }).toMatchObject({ status });
  return errorDto.parse(res.body).error.message;
}

/** Stores an API key directly and returns it as a client would send it. */
export async function apiKeyFor(session: TestSession, scopes: ApiKeyScope[]): Promise<string> {
  const raw = `bfk_${randomToken(32)}`;
  await ApiKey.create({
    organizationId: session.organizationId,
    name: 'Test key',
    prefix: raw.slice(0, 12),
    keyHash: sha256Hex(raw),
    scopes,
    createdBy: session.userId,
  });
  return raw;
}

type Method = 'get' | 'post' | 'put' | 'patch' | 'delete';

/** A request with an API key instead of a session. */
export const withKey = (key: string, method: Method, url: string, body?: object) => {
  const call = request(testApp())[method](url).set('Authorization', `Bearer ${key}`);
  return body ? call.send(body) : call;
};

/** Audit entries of an organisation as they are stored, oldest first. */
export const auditOf = (organizationId: Types.ObjectId, action?: string) =>
  AuditLog.find({ organizationId, ...(action ? { action } : {}) })
    .sort({ seq: 1 })
    .lean();

/** Writes an entry the way the modules do. */
export const record = (session: TestSession, input: Partial<AuditInput>) =>
  recordAudit({
    organizationId: session.organizationId,
    action: 'project.updated',
    actor: { type: 'user', id: String(session.userId), name: 'Ada Lovelace' },
    target: { type: 'project', id: null },
    ...input,
  });

/** Signs in another person who belongs to the organisation of `first`. */
export const join = (first: TestSession, role: Role) =>
  loginAs(role, { organizationId: first.organizationId });

/** The stored role of this person, or null without a membership. */
export const roleOf = async (who: TestSession) =>
  (await Membership.findOne({ organizationId: who.organizationId, userId: who.userId }).lean())
    ?.role ?? null;
