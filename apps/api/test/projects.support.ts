import { vi } from 'vitest';
import { z } from 'zod';
import type { Types } from 'mongoose';
import {
  COMPONENT_KINDS,
  CRITICALITIES,
  DECISIONS,
  riskPolicySchema,
  type AnalysisCandidateDTO,
  type ComponentDTO,
  type ProjectDTO,
  type RepositoryDTO,
  type UpdatedProjectDTO,
} from '@bifrost/shared';
import {
  AuditLog,
  Component,
  IntegrationConfig,
  PullRequest,
  Repository,
  type IAuditLog,
  type IComponent,
  type IPullRequest,
} from '../src/db/models';
import { encryptSecret } from '../src/lib/crypto';
import { runnerAvailability } from '../src/providers/runners/availability';
import { createRepositoryFixture, loginAs, type TestSession } from './helpers';

/**
 * Shared by the tests of projects and the graph. The schemas are strict copies of the response
 * contracts: a field that is missing, superfluous or of another type fails the test.
 */

const id = z.string().regex(/^[a-f0-9]{24}$/);
const time = z.iso.datetime();

const projectFields = {
  id,
  name: z.string(),
  slug: z.string(),
  description: z.string(),
  policy: riskPolicySchema,
  repositoryCount: z.number().int(),
  componentCount: z.number().int(),
  openPullRequests: z.number().int(),
  lastDecision: z.enum(DECISIONS).nullable(),
  createdAt: time,
  updatedAt: time,
};
export const projectDto = z.strictObject(projectFields) satisfies z.ZodType<ProjectDTO>;

export const updatedProjectDto = z.strictObject({
  ...projectFields,
  policyImpact: z
    .strictObject({ changes: z.array(z.any()), assessed: z.number().int() })
    .nullable(),
}) satisfies z.ZodType<UpdatedProjectDTO>;

export const repositoryDto = z.strictObject({
  id,
  projectId: id,
  provider: z.enum(['github', 'local']),
  repoKey: z.string(),
  fullName: z.string(),
  defaultBranch: z.string(),
  htmlUrl: z.string().nullable(),
  configStatus: z.enum(['valid', 'missing', 'invalid', 'unknown']),
  configIssues: z.array(z.string()),
  webhookStatus: z.enum(['active', 'missing', 'error', 'not_applicable']),
  runnerStatus: z.enum(['github_actions', 'local', 'not_configured']),
  componentCount: z.number().int(),
  lastSyncedAt: time.nullable(),
  createdAt: time,
  webhookError: z.string().nullable(),
  runnerNote: z.string().nullable(),
  syncError: z.string().nullable(),
}) satisfies z.ZodType<RepositoryDTO>;

export const componentDto = z.strictObject({
  id,
  projectId: id,
  repositoryId: id,
  repoKey: z.string(),
  componentKey: z.string(),
  nodeId: z.string(),
  name: z.string(),
  kind: z.enum(COMPONENT_KINDS),
  paths: z.array(z.string()),
  criticality: z.enum(CRITICALITIES),
  source: z.enum(['config', 'manual']),
}) satisfies z.ZodType<ComponentDTO>;

export const candidateDto = z.strictObject({
  number: z.number().int().nullable(),
  title: z.string(),
  headRef: z.string(),
  headSha: z.string(),
  baseRef: z.string(),
  author: z.string().nullable(),
  updatedAt: z.string().nullable(),
  pullRequestId: id.nullable(),
}) satisfies z.ZodType<AnalysisCandidateDTO>;

/** Looks like a real token, so that a leak of it is found by the redaction as well. */
export const TEST_TOKEN = `ghp_${'t'.repeat(36)}`;

/** Gives the organisation a GitHub token of its own. */
export async function connectGitHub(session: TestSession, token = TEST_TOKEN): Promise<void> {
  await IntegrationConfig.create({
    organizationId: session.organizationId,
    provider: 'github',
    status: 'connected',
    accountLabel: 'octo-tester',
    tokenEnc: encryptSecret(token),
    tokenLast4: token.slice(-4),
    connectedBy: session.userId,
    connectedAt: new Date(),
  });
}

/**
 * For test files that mock the module: answers like the contract says, without looking at settings
 * of the machine that runs the tests.
 */
export function mockRunnerAvailability(): void {
  vi.mocked(runnerAvailability).mockImplementation((repository, { hasToken }) => {
    if (repository.runner.mode === 'none') return { available: false, reason: 'no runner' };
    if (repository.provider === 'local') return { available: true, kind: 'local' };
    return hasToken
      ? { available: true, kind: 'github_actions' }
      : { available: false, reason: 'GitHub is not connected' };
  });
}

/** The same organisation with every role, and somebody from another one. */
export async function people() {
  const owner = await loginAs('owner');
  const { organizationId } = owner;
  const [admin, reviewer, developer, viewer, stranger] = await Promise.all([
    loginAs('admin', { organizationId }),
    loginAs('reviewer', { organizationId }),
    loginAs('developer', { organizationId }),
    loginAs('viewer', { organizationId }),
    loginAs('owner'),
  ]);
  return { owner, admin, reviewer, developer, viewer, stranger };
}

/** Audit entries of an organisation, oldest first. */
export const auditEntries = (session: TestSession, action?: string): Promise<IAuditLog[]> =>
  AuditLog.find({ organizationId: session.organizationId, ...(action ? { action } : {}) })
    .sort({ seq: 1 })
    .lean<IAuditLog[]>();

export const storedRepository = (repositoryId: string | Types.ObjectId) =>
  Repository.findById(repositoryId).select('+webhook.secretEnc').lean().orFail();

let nextNumber = 100;

/** A pull request row as the pipeline leaves it; pass what the test cares about. */
export async function createPullRequest(
  session: TestSession,
  repository: { _id: Types.ObjectId; projectId: Types.ObjectId; repoKey: string; fullName: string },
  input: Partial<Omit<IPullRequest, 'latest'>> & { latest?: Partial<IPullRequest['latest']> } = {},
) {
  const number = input.number ?? nextNumber++;
  const now = new Date('2026-12-01T10:00:00.000Z');
  return PullRequest.create({
    organizationId: session.organizationId,
    projectId: repository.projectId,
    repositoryId: repository._id,
    repoKey: repository.repoKey,
    repoFullName: repository.fullName,
    number,
    title: `Change ${number}`,
    body: '',
    author: 'octo-author',
    htmlUrl: null,
    baseBranch: 'main',
    baseSha: 'b'.repeat(40),
    headBranch: `feature-${number}`,
    headSha: String(number).padStart(40, '0'),
    fromFork: false,
    githubState: 'open',
    pipelineState: 'reported',
    openedAt: now,
    lastEventAt: now,
    ...input,
  });
}

export async function createComponentRow(
  repository: Awaited<ReturnType<typeof createRepositoryFixture>>,
  input: Partial<IComponent> & { componentKey: string },
) {
  const { organizationId, projectId, repoKey } = repository;
  return Component.create({
    organizationId,
    projectId,
    repositoryId: repository._id,
    repoKey,
    nodeId: `component:${repoKey}:${input.componentKey}`,
    name: input.componentKey,
    kind: 'service',
    paths: ['src/**'],
    criticality: 'medium',
    source: 'config',
    ...input,
  });
}
