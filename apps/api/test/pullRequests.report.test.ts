import { beforeAll, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import type { ImpactAnalysis, PullRequestReportDTO, ValidationPlan } from '@bifrost/shared';
import {
  Approval,
  AuditLog,
  EvidenceRecord,
  PullRequest,
  Release,
  type IPullRequest,
} from '../src/db/models';
import { recordAudit } from '../src/modules/audit/service';
import { client } from './helpers';
import {
  BLOCKED,
  CONTRACT,
  READY,
  TESTS,
  apiKeyClient,
  contract,
  createPull,
  createStage,
  reload,
  sha,
  storeApproval,
  storeRun,
  tests,
  type StoredRun,
} from './pullRequests.fixtures';
import {
  API,
  WEB,
  at,
  explain,
  pullWith,
  reportOf,
  reportPath,
  reviewer,
  setTheStage,
  stage,
  viewer,
  web,
} from './pullRequests.report.helpers';

/** What a report contains, and who gets to see it. */

beforeAll(setTheStage);

describe('the report of a blocked pull request', () => {
  const impact: ImpactAnalysis = {
    changed: [
      { nodeId: 'endpoint:acme/customer-api:GET /api/users/:param', reason: 'contract_changed' },
    ],
    impacted: [
      {
        nodeId: WEB,
        distance: 2,
        path: ['a', 'b', WEB],
        via: ['consumes', 'contains'],
        confidence: 'static',
      },
    ],
    affectedComponents: [API, WEB],
    limitations: [
      'One route is built at run time and was not followed.',
      'One call uses an address that is not known.',
    ],
  };
  const impactGraph = {
    nodes: [{ id: WEB, kind: 'component', label: 'customer-web' }],
    edges: [],
  };
  const plan: ValidationPlan = {
    checks: [
      {
        checkId: TESTS,
        category: 'tests',
        name: 'Unit tests',
        executor: 'runner',
        repoKey: 'acme/customer-api',
        required: true,
        reason: 'Changed files are covered by this test suite.',
        targetNodeIds: [API],
        runnerKind: 'unit_tests',
        command: 'npm test',
      },
    ],
    unvalidatedNodeIds: [],
    notes: ['The mobile app has no check.'],
  };
  let pull: IPullRequest;
  let stored: StoredRun;
  let report: PullRequestReportDTO;

  beforeAll(async () => {
    pull = await createPull(stage, { number: 184 });
    stored = await storeRun(pull, [contract('failed'), tests('passed')], {
      at: at('09:03:00'),
      impact,
      analysis: {
        impactGraph: impactGraph as never,
        plan,
        changes: [
          {
            repoKey: 'acme/customer-api',
            path: 'src/users/serialize.ts',
            status: 'renamed',
            previousPath: 'src/users/dto.ts',
            additions: 3,
            deletions: 2,
            componentNodeId: API,
          },
          {
            repoKey: 'acme/customer-api',
            path: 'README.md',
            status: 'modified',
            additions: 1,
            deletions: 0,
            componentNodeId: null,
          },
        ],
        limitations: [
          'Generated files were skipped.',
          'One route is built at run time and was not followed.',
        ],
        snapshots: [
          {
            repositoryId: stage.repository._id,
            repoKey: 'acme/customer-api',
            branch: 'main',
            sha: pull.headSha,
          },
          {
            repositoryId: web.repository._id,
            repoKey: 'acme/customer-web',
            branch: 'main',
            sha: sha('web-1'),
          },
        ],
      },
      run: {
        trigger: 'webhook',
        externalRunId: '77',
        externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/77',
        notes: ['One result was not asked for and is ignored.'],
        runnerRequest: { protocolVersion: 1 } as never,
      },
    });
    await EvidenceRecord.updateOne(
      { validationRunId: stored.run._id, key: CONTRACT },
      {
        $set: {
          source: { repoKey: 'acme/customer-web', file: 'src/Profile.tsx', line: 12 },
          reproduce: { description: 'Open the profile page.' },
          startedAt: '2026-12-01T09:02:10.000Z',
          finishedAt: '2026-12-01T09:02:11.000Z',
          durationMs: 1_000,
          runUrl: 'https://github.com/acme/customer-api/actions/runs/77',
        },
      },
    );
    pull = await reload(pull);
    await explain(pull, stored, stored.assessment!);
    await storeApproval(pull, reviewer, 'request_changes', {
      userName: 'rea',
      comment: 'Keep name until the web app has moved on.',
      decisionAtTime: 'BLOCKED',
      createdAt: at('09:30:00'),
    });
    report = await reportOf(pull);
  });

  it('has the parts of the contract and no others', () => {
    expect(Object.keys(report).sort()).toEqual([
      'ai',
      'approvalState',
      'approvals',
      'changes',
      'comparedWith',
      'earlierDecision',
      'evidence',
      'impact',
      'impactGraph',
      'limitations',
      'plan',
      'pullRequest',
      'risk',
      'timeline',
      'validationRuns',
    ]);
    expect(JSON.stringify(report)).not.toMatch(
      /"(_id|__v|organizationId|inputTokens|correlationId|runnerRequest|runnerChecks|deadlineAt|evidenceSeq|sequence|acceptedProblems|assessmentId|contractChanges|declaredCriticality)"/,
    );
  });

  it('starts with the pull request as the list shows it, plus the description', async () => {
    const list = await client(viewer).get('/api/v1/pull-requests?q=%23184');
    expect(report.pullRequest).toEqual({
      ...list.body.items[0],
      body: 'Part of the profile clean-up.',
    });
    expect(report.pullRequest).toMatchObject({ decision: 'BLOCKED', affectedComponents: 2 });
  });

  it('lists changes, impact and plan as they were analysed', () => {
    expect(report.changes).toEqual([
      {
        repoKey: 'acme/customer-api',
        path: 'src/users/serialize.ts',
        status: 'renamed',
        previousPath: 'src/users/dto.ts',
        additions: 3,
        deletions: 2,
        componentNodeId: API,
      },
      {
        repoKey: 'acme/customer-api',
        path: 'README.md',
        status: 'modified',
        additions: 1,
        deletions: 0,
        componentNodeId: null,
      },
    ]);
    expect(report.impact).toEqual(impact);
    expect(report.impactGraph).toEqual(impactGraph);
    expect(report.plan).toEqual(plan);
  });

  it('tells how the run went', () => {
    expect(report.validationRuns).toEqual([
      {
        id: String(stored.run._id),
        pullRequestId: String(pull._id),
        headSha: pull.headSha,
        status: 'completed',
        trigger: 'webhook',
        runner: 'github_actions',
        externalRunId: '77',
        externalRunUrl: 'https://github.com/acme/customer-api/actions/runs/77',
        checksPlanned: 2,
        checksCompleted: 2,
        startedAt: '2026-12-01T09:02:10.000Z',
        finishedAt: '2026-12-01T09:02:55.000Z',
        error: null,
        createdAt: '2026-12-01T09:02:05.000Z',
        notes: ['One result was not asked for and is ignored.'],
      },
    ]);
  });

  it('cites the evidence, and leaves out what was never recorded', async () => {
    const [first, second] = await EvidenceRecord.find({ validationRunId: stored.run._id })
      .sort({ sequence: 1 })
      .lean();
    const common = {
      projectId: String(stage.projectId),
      pullRequestId: String(pull._id),
      validationRunId: String(stored.run._id),
      headSha: pull.headSha,
      required: true,
      summary: '',
      details: {},
      relatedNodeIds: [],
    };
    expect(report.evidence).toEqual([
      {
        ...common,
        id: String(first!._id),
        evidenceId: 'E-001',
        key: CONTRACT,
        category: 'api_contract',
        checkName: 'contract',
        status: 'failed',
        severity: 'high',
        title: `${CONTRACT} failed`,
        executor: 'static',
        source: { repoKey: 'acme/customer-web', file: 'src/Profile.tsx', line: 12 },
        reproduce: { description: 'Open the profile page.' },
        startedAt: '2026-12-01T09:02:10.000Z',
        finishedAt: '2026-12-01T09:02:11.000Z',
        durationMs: 1_000,
        runUrl: 'https://github.com/acme/customer-api/actions/runs/77',
        createdAt: first!.createdAt.toISOString(),
      },
      {
        ...common,
        id: String(second!._id),
        evidenceId: 'E-002',
        key: TESTS,
        category: 'tests',
        checkName: 'runner',
        status: 'passed',
        severity: 'info',
        title: `${TESTS} passed`,
        executor: 'runner',
        createdAt: second!.createdAt.toISOString(),
      },
    ]);
  });

  it('shows the whole calculation behind the decision', () => {
    const { _id, policy, createdAt, ...assessment } = stored.assessment!;
    expect(report.risk).toEqual({
      id: String(_id),
      pullRequestId: String(pull._id),
      headSha: pull.headSha,
      score: assessment.score,
      band: assessment.band,
      decision: 'BLOCKED',
      decisionReasons: assessment.decisionReasons,
      factors: assessment.factors,
      gates: assessment.gates,
      impactCoverage: assessment.impactCoverage,
      missingRequired: [],
      unknowns: assessment.unknowns,
      policyVersion: assessment.policyVersion,
      calculationVersion: assessment.calculationVersion,
      inputHash: assessment.inputHash,
      weights: policy.weights,
      createdAt: createdAt.toISOString(),
    });
    const failed = report.risk!.gates.filter((gate) => !gate.passed);
    expect(failed.map((gate) => [gate.gateId, gate.evidenceIds])).toEqual([
      ['breaking-contract', ['E-001']],
    ]);
  });

  it('has the explanation that was written for this decision', () => {
    expect(report.ai).toMatchObject({
      pullRequestId: String(pull._id),
      source: 'grok',
      decisionAtGeneration: 'BLOCKED',
      headline: 'customer-web still reads user.name',
    });
  });

  it('says who holds it back and why this person cannot approve', async () => {
    expect(report.approvals).toHaveLength(1);
    expect(report.approvalState).toEqual({
      required: 1,
      validApprovals: 0,
      blockedBy: report.approvals[0],
      canApprove: false,
      reason: 'The decision is BLOCKED. Fix the cause, or ask an admin or owner to override it.',
      approvedForRelease: false,
    });
    expect((await reportOf(pull, viewer)).approvalState.reason).toBe(
      'Your role is viewer. Approving takes the reviewer role or higher.',
    );
  });

  it('names every limitation once', () => {
    expect(report.limitations).toEqual([
      'Generated files were skipped.',
      'One route is built at run time and was not followed.',
      'One call uses an address that is not known.',
    ]);
  });

  it('tells the story from the beginning', () => {
    expect(report.timeline.map((e) => [e.at.slice(11, 19), e.type, e.title, e.actor])).toEqual([
      ['09:00:00', 'opened', 'Opened #184', 'ada'],
      ['09:02:00', 'analysis', 'Change analysed', undefined],
      ['09:02:10', 'validation_started', 'Validation started', undefined],
      ['09:02:55', 'validation_finished', 'Validation finished', undefined],
      ['09:03:00', 'decision', 'Decision: BLOCKED', undefined],
      ['09:30:00', 'approval', 'Changes requested', 'rea'],
    ]);
    expect(report.timeline[1]!.detail).toBe(
      `2 changed files in ${pull.headSha.slice(0, 7)}, 2 affected components`,
    );
  });

  it('is the same after the outcome was recorded, plus the end of the story', async () => {
    await recordAudit({
      organizationId: pull.organizationId,
      action: 'pull_request.closed',
      actor: { type: 'user', id: String(reviewer.userId), name: 'rea' },
      target: { type: 'pull_request', id: String(pull._id) },
      metadata: { repository: pull.repoFullName, number: pull.number, merged: true },
    });
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { githubState: 'merged', mergedAt: at('10:00:00'), mergeSha: sha('merge') } },
    );
    await Release.create({
      organizationId: pull.organizationId,
      projectId: pull.projectId,
      repositoryId: pull.repositoryId,
      pullRequestId: pull._id,
      prNumber: pull.number,
      repoFullName: pull.repoFullName,
      title: pull.title,
      mergeSha: sha('merge'),
      mergedAt: at('10:00:00'),
      outcome: 'rolled_back',
      outcomeNote: 'The profile page was empty.',
      outcomeRecordedAt: at('11:00:00'),
      outcomeRecordedBy: 'olga',
    });
    const later = await reportOf(pull);
    expect(later.timeline.slice(0, report.timeline.length)).toEqual(report.timeline);
    expect(later.timeline.slice(report.timeline.length)).toEqual([
      { at: '2026-12-01T10:00:00.000Z', type: 'merged', title: 'Merged into main', actor: 'rea' },
      {
        at: '2026-12-01T11:00:00.000Z',
        type: 'outcome',
        title: 'Release outcome: rolled back',
        detail: 'The profile page was empty.',
        actor: 'olga',
      },
    ]);
    expect(later.approvalState.reason).toBe('This pull request is merged.');
    expect(later.risk).toEqual(report.risk);
  });
});

describe('who can read it', () => {
  it('everybody in the organisation and keys with the scope, who cannot approve', async () => {
    const { pull } = await pullWith(READY);
    expect((await reportOf(pull, viewer)).pullRequest.id).toBe(String(pull._id));
    const key = await apiKeyClient(stage, ['pull_requests:read']);
    const res = await key.get(reportPath(pull));
    expect(res.status).toBe(200);
    expect(res.body.approvalState).toMatchObject({
      canApprove: false,
      reason: 'Approving takes a signed-in person with the reviewer role or higher.',
    });
    expect((await reportOf(pull, reviewer)).approvalState).toMatchObject({
      canApprove: true,
      reason: null,
    });
  });

  it('nobody else', async () => {
    const { pull } = await pullWith(READY);
    const other = await createStage({ fullName: 'rival/customer-api' });
    expect((await client(other.owner).get(reportPath(pull))).status).toBe(404);
    expect((await client(null).get(reportPath(pull))).status).toBe(401);
    const foreign = await apiKeyClient(other, ['pull_requests:read']);
    expect((await foreign.get(reportPath(pull))).status).toBe(404);
    const stranger = await apiKeyClient(stage, ['analytics:read']);
    expect((await stranger.get(reportPath(pull))).status).toBe(403);
    for (const id of [String(new Types.ObjectId()), 'nonsense', '184']) {
      expect((await client(viewer).get(`/api/v1/pull-requests/${id}`)).status).toBe(404);
    }
  });

  it('and reading changes nothing', async () => {
    const { pull } = await pullWith(BLOCKED);
    const before = await reload(pull);
    const entries = await AuditLog.countDocuments();
    await reportOf(pull);
    expect(await reload(pull)).toEqual(before);
    expect(await AuditLog.countDocuments()).toBe(entries);
    expect(await Approval.countDocuments({ pullRequestId: pull._id })).toBe(0);
  });
});
