import { createHash, randomUUID } from 'node:crypto';
import mongoose, { Types } from 'mongoose';
import request from 'supertest';
import { assessRisk } from '@bifrost/engine';
import {
  DEFAULT_RISK_POLICY,
  formatEvidenceId,
  type ApiKeyScope,
  type ApprovalAction,
  type EvidenceCategory,
  type EvidenceStatus,
  type ImpactAnalysis,
  type RiskPolicy,
  type Role,
} from '@bifrost/shared';
import {
  ApiKey,
  Approval,
  ChangeAnalysis,
  EvidenceRecord,
  Project,
  PullRequest,
  RiskAssessment,
  ValidationRun,
  type IChangeAnalysis,
  type IPullRequest,
  type IRepository,
  type IRiskAssessment,
  type IValidationRun,
} from '../src/db/models';
import { randomToken, sha256Hex } from '../src/lib/crypto';
import { API_KEY_PREFIX } from '../src/middleware/auth';
import {
  createProjectFixture,
  createRepositoryFixture,
  loginAs,
  testApp,
  type TestSession,
} from './helpers';

/**
 * Stores what the pipeline stores, so that these tests do not depend on it. Decisions come from the
 * real engine: gates, missing evidence and scores are the ones production would see.
 */

/** A commit id that looks like one and is the same in every run. */
export const sha = (name: string): string => createHash('sha1').update(name).digest('hex');

export interface Stage {
  owner: TestSession;
  projectId: Types.ObjectId;
  repository: IRepository;
}

export async function createStage(
  opts: {
    owner?: TestSession;
    provider?: 'github' | 'local';
    fullName?: string;
    policy?: Partial<RiskPolicy>;
  } = {},
): Promise<Stage> {
  const owner = opts.owner ?? (await loginAs('owner'));
  const project = await createProjectFixture(owner);
  if (opts.policy) await setPolicy(project._id, opts.policy);
  const repository = await createRepositoryFixture(owner, project._id, {
    fullName: opts.fullName ?? 'acme/customer-api',
    provider: opts.provider ?? 'github',
    localPath: opts.provider === 'local' ? 'C:/repos/customer-api' : undefined,
  });
  return { owner, projectId: project._id, repository: repository.toObject() as IRepository };
}

export const setPolicy = (projectId: Types.ObjectId, policy: Partial<RiskPolicy>) =>
  Project.updateOne(
    { _id: projectId },
    { $set: { policy: { ...DEFAULT_RISK_POLICY, ...policy } } },
  );

/** Somebody else in the same organisation. */
export const join = (stage: Stage, role: Role, name?: string): Promise<TestSession> =>
  loginAs(role, { organizationId: stage.owner.organizationId, name });

export async function createPull(
  { repository }: Stage,
  overrides: Partial<Omit<IPullRequest, 'latest'>> = {},
): Promise<IPullRequest> {
  const number = overrides.number ?? 184;
  const openedAt = overrides.openedAt ?? new Date('2026-12-01T09:00:00Z');
  const pull = await PullRequest.create({
    organizationId: repository.organizationId,
    projectId: repository.projectId,
    repositoryId: repository._id,
    repoKey: repository.repoKey,
    repoFullName: repository.fullName,
    number,
    title: 'Rename name to fullName',
    body: 'Part of the profile clean-up.',
    author: 'ada',
    htmlUrl: `https://github.com/${repository.fullName}/pull/${number}`,
    baseBranch: 'main',
    baseSha: sha('base'),
    headBranch: 'rename-full-name',
    headSha: sha('head-1'),
    lastEventAt: openedAt,
    openedAt,
    ...overrides,
  });
  return pull.toObject();
}

export const reload = async (pull: Pick<IPullRequest, '_id'>): Promise<IPullRequest> =>
  (await PullRequest.findById(pull._id).lean<IPullRequest>())!;

export interface Check {
  key: string;
  category: EvidenceCategory;
  status: EvidenceStatus;
  required?: boolean;
  details?: Record<string, unknown>;
}

export const CONTRACT = 'contract:GET /api/users/:param:acme/customer-web/src/api/users.ts';
export const TESTS = 'runner:acme/customer-api:unit_tests';

export const contract = (status: EvidenceStatus, key = CONTRACT): Check => ({
  key,
  category: 'api_contract',
  status,
});
export const tests = (status: EvidenceStatus, key = TESTS): Check => ({
  key,
  category: 'tests',
  status,
});

export const READY = [contract('passed'), tests('passed')];
export const WARNINGS = [contract('warning'), tests('passed')];
export const BLOCKED = [contract('failed'), tests('passed')];
export const INCOMPLETE = [contract('passed'), tests('not_run')];

const NO_IMPACT: ImpactAnalysis = {
  changed: [],
  impacted: [],
  affectedComponents: [],
  limitations: [],
};

export interface RunOptions {
  /** When the assessment was made. The analysis and the run are a little older. */
  at?: Date;
  policy?: RiskPolicy;
  impact?: Partial<ImpactAnalysis>;
  analysis?: Partial<IChangeAnalysis>;
  run?: Partial<IValidationRun>;
  /** Evidence is there and the decision is not, as in the middle of a run. */
  undecided?: boolean;
}

export interface StoredRun {
  analysis: IChangeAnalysis;
  run: IValidationRun;
  assessment: IRiskAssessment | null;
}

/** One complete pass over the current commit: analysis, run, evidence, decision. */
export async function storeRun(
  pull: IPullRequest,
  checks: readonly Check[],
  opts: RunOptions = {},
): Promise<StoredRun> {
  const at = opts.at ?? new Date();
  const before = (seconds: number) => new Date(at.getTime() - seconds * 1000);
  const { organizationId, projectId, headSha } = await reload(pull);
  const owned = { organizationId, projectId, pullRequestId: pull._id, headSha };
  const impact = { ...NO_IMPACT, ...opts.impact };

  const analysis = await ChangeAnalysis.create({
    ...owned,
    baseSha: pull.baseSha,
    changes: [],
    impact,
    impactGraph: { nodes: [], edges: [] },
    plan: { checks: [], unvalidatedNodeIds: [], notes: [] },
    createdAt: before(60),
    ...opts.analysis,
  });
  const run = await ValidationRun.create({
    ...owned,
    analysisId: analysis._id,
    status: opts.undecided ? 'running' : 'completed',
    runner: 'github_actions',
    correlationId: randomUUID(),
    checksPlanned: checks.length,
    checksCompleted: checks.filter((c) => !['not_run', 'unknown'].includes(c.status)).length,
    startedAt: before(50),
    finishedAt: opts.undecided ? null : before(5),
    createdAt: before(55),
    ...opts.run,
  });
  await EvidenceRecord.insertMany(
    checks.map((check, i) => ({
      ...owned,
      validationRunId: run._id,
      evidenceId: formatEvidenceId(i + 1),
      sequence: i + 1,
      key: check.key,
      category: check.category,
      checkName: check.key.split(':')[0],
      status: check.status,
      severity: check.status === 'failed' ? 'high' : 'info',
      required: check.required ?? true,
      title: `${check.key} ${check.status}`,
      summary: '',
      executor: check.category === 'tests' ? 'runner' : 'static',
      details: check.details ?? {},
      relatedNodeIds: [],
    })),
  );
  const assessment = opts.undecided
    ? null
    : await storeAssessment(pull, run.toObject(), { at, impact, policy: opts.policy });
  return { analysis: analysis.toObject(), run: run.toObject(), assessment };
}

/** Assesses the evidence of a run as it is now, and makes the result the one people see. */
export async function storeAssessment(
  pull: Pick<IPullRequest, '_id'>,
  run: IValidationRun,
  opts: { at?: Date; policy?: RiskPolicy; impact?: ImpactAnalysis } = {},
): Promise<IRiskAssessment> {
  const at = opts.at ?? new Date();
  const impact = opts.impact ?? NO_IMPACT;
  const project = await Project.findById(run.projectId).lean();
  const policy = opts.policy ?? project!.policy;
  const evidence = await EvidenceRecord.find({ validationRunId: run._id }).lean();
  const result = assessRisk({
    evidence: evidence.map((e) => ({
      evidenceId: e.evidenceId,
      key: e.key,
      category: e.category,
      status: e.status,
      severity: e.severity,
      required: e.required,
      executor: e.executor,
      relatedNodeIds: e.relatedNodeIds,
      details: e.details,
    })),
    impact,
    componentCriticality: {},
    policy,
  });
  const assessment = await RiskAssessment.create({
    ...result,
    organizationId: run.organizationId,
    projectId: run.projectId,
    pullRequestId: run.pullRequestId,
    validationRunId: run._id,
    headSha: run.headSha,
    policy,
    createdAt: at,
  });
  await PullRequest.updateOne(
    { _id: pull._id, headSha: run.headSha },
    {
      $set: {
        pipelineState: 'reported',
        latest: {
          headSha: run.headSha,
          analysisId: run.analysisId,
          validationRunId: run._id,
          assessmentId: assessment._id,
          aiAnalysisId: null,
          decision: result.decision,
          riskScore: result.score,
          riskBand: result.band,
          impactCoveragePercent: result.impactCoverage.percent,
          affectedComponents: impact.affectedComponents.length,
          decidedAt: at,
        },
      },
    },
  );
  return assessment.toObject();
}

/** An approval as the database has it, for states that cannot be reached through the route. */
export const storeApproval = (
  pull: IPullRequest,
  person: TestSession,
  action: ApprovalAction,
  overrides: Record<string, unknown> = {},
) =>
  Approval.create({
    organizationId: pull.organizationId,
    projectId: pull.projectId,
    pullRequestId: pull._id,
    headSha: pull.headSha,
    action,
    comment: action === 'approve' ? '' : 'Because of reasons',
    userId: person.userId,
    userName: person.email,
    role: person.role,
    ...overrides,
  });

/** A machine client with exactly these scopes. */
export async function apiKeyClient(stage: Stage, scopes: ApiKeyScope[]) {
  const raw = `${API_KEY_PREFIX}${randomToken(24)}`;
  await ApiKey.create({
    organizationId: stage.owner.organizationId,
    name: 'n8n',
    prefix: raw.slice(0, 8),
    keyHash: sha256Hex(raw),
    scopes,
    createdBy: stage.owner.userId,
  });
  const bearer = `Bearer ${raw}`;
  return {
    get: (url: string) => request(testApp()).get(url).set('Authorization', bearer),
    post: (url: string, body: object) =>
      request(testApp()).post(url).set('Authorization', bearer).send(body),
  };
}

/** The operations that `work` sends to the database, such as "pullrequests.find", sorted. */
export async function countQueries(work: () => Promise<unknown>): Promise<string[]> {
  const seen: string[] = [];
  mongoose.set('debug', (collection: string, method: string) => {
    seen.push(`${collection}.${method}`);
  });
  try {
    await work();
  } finally {
    mongoose.set('debug', false);
  }
  return seen.sort();
}
