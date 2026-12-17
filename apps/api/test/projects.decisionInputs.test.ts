import { beforeEach, describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { assessRisk } from '@bifrost/engine';
import {
  DEFAULT_RISK_POLICY,
  type DecisionInputDTO,
  type EvidenceForRisk,
  type ImpactAnalysis,
} from '@bifrost/shared';
import { ChangeAnalysis, EvidenceRecord, ValidationRun } from '../src/db/models';
import { client, createProjectFixture, createRepositoryFixture, resetDatabase } from './helpers';
import { createComponentRow, createPullRequest, people } from './projects.support';

const API = 'component:acme/api:api';
const WEB = 'component:acme/web:web';

const impact: ImpactAnalysis = {
  changed: [{ nodeId: 'module:acme/api:src/users.ts', reason: 'file_modified' }],
  impacted: [],
  affectedComponents: [API, WEB],
  limitations: [],
};

interface Decided extends NonNullable<Parameters<typeof createPullRequest>[2]> {
  checksPlanned?: number;
  /** The commit that the stored result is for, when the pull request has moved on since. */
  decidedFor?: string;
}

async function setUp() {
  const team = await people();
  const project = await createProjectFixture(team.owner);
  const repository = await createRepositoryFixture(team.owner, project._id, {
    fullName: 'acme/api',
  });
  const url = `/api/v1/projects/${String(project._id)}/decision-inputs`;

  /** An open pull request with a finished run, stored the way the pipeline stores it. */
  async function decide({ checksPlanned = 2, decidedFor, ...input }: Decided = {}) {
    const own = { organizationId: team.owner.organizationId, projectId: project._id };
    const headSha = input.headSha ?? String(input.number ?? 1).padStart(40, 'a');
    const latest = {
      headSha: decidedFor ?? headSha,
      analysisId: new Types.ObjectId(),
      validationRunId: new Types.ObjectId(),
      assessmentId: new Types.ObjectId(),
      decision: 'BLOCKED' as const,
    };
    const pull = await createPullRequest(team.owner, repository, { latest, headSha, ...input });
    await ValidationRun.create({
      ...own,
      _id: latest.validationRunId,
      pullRequestId: pull._id,
      analysisId: latest.analysisId,
      headSha: latest.headSha,
      status: 'completed',
      runner: 'static_only',
      correlationId: String(latest.validationRunId),
      checksPlanned,
      finishedAt: new Date(),
    });
    await ChangeAnalysis.create({
      ...own,
      _id: latest.analysisId,
      pullRequestId: pull._id,
      baseSha: 'base',
      headSha: pull.headSha,
      impact,
      impactGraph: { nodes: [], edges: [] },
      plan: { checks: [] },
      declaredCriticality: [
        { nodeId: API, criticality: 'low' },
        { nodeId: WEB, criticality: 'medium' },
      ],
    });
    for (const sequence of [2, 1]) {
      await EvidenceRecord.create({
        ...own,
        pullRequestId: pull._id,
        validationRunId: latest.validationRunId,
        headSha: pull.headSha,
        evidenceId: `E-00${sequence}`,
        sequence,
        key: `check:${sequence}`,
        category: sequence === 1 ? 'api_contract' : 'tests',
        checkName: 'Check',
        status: sequence === 1 ? 'failed' : 'passed',
        severity: sequence === 1 ? 'critical' : 'info',
        required: true,
        title: 'Title',
        summary: 'Summary that the scoring does not read',
        executor: 'static',
        details: { logExcerpt: 'long and of no interest here' },
        relatedNodeIds: [API],
      });
    }
    return pull;
  }
  return { ...team, project, repository, url, decide };
}

beforeEach(resetDatabase);

describe('what open decisions are calculated from', () => {
  it('returns evidence, impact and the criticality in effect of every open decision', async () => {
    const { viewer, owner, repository, url, decide } = await setUp();
    const pull = await decide({ number: 48, title: 'Rename name to fullName' });
    const running = await decide({ number: 49, pipelineState: 'validating' });
    await decide({ number: 50, githubState: 'merged' });
    await createPullRequest(owner, repository, { number: 51, pipelineState: 'analysing' });
    // Somebody raised the criticality of the API in the workspace.
    await createComponentRow(repository, { componentKey: 'api', criticality: 'critical' });

    const res = await client(viewer).get(url);
    expect(res.status).toBe(200);
    const inputs = res.body as DecisionInputDTO[];
    expect(inputs.map((i) => [i.number, i.running]).sort()).toEqual([
      [48, false],
      [49, true],
    ]);
    expect(inputs.find((i) => i.number === 49)?.pullRequestId).toBe(String(running._id));
    const evidence = (id: string, rest: Partial<EvidenceForRisk>) => ({
      evidenceId: id,
      required: true,
      executor: 'static',
      relatedNodeIds: [API],
      ...rest,
    });
    expect(inputs.find((i) => i.number === 48)).toEqual({
      pullRequestId: String(pull._id),
      number: 48,
      title: 'Rename name to fullName',
      repoFullName: 'acme/api',
      running: false,
      evidence: [
        evidence('E-001', {
          key: 'check:1',
          category: 'api_contract',
          status: 'failed',
          severity: 'critical',
        }),
        evidence('E-002', {
          key: 'check:2',
          category: 'tests',
          status: 'passed',
          severity: 'info',
        }),
      ],
      impact,
      componentCriticality: { [API]: 'critical', [WEB]: 'medium' },
    });
  });

  it('leaves out what cannot be calculated again', async () => {
    const { viewer, url, decide } = await setUp();
    await decide({ number: 60 });
    // A check without a row would look like a check that was never planned.
    await decide({ number: 61, checksPlanned: 3 });
    await decide({ number: 62, decidedFor: 'f'.repeat(40) });
    const res = await client(viewer).get(url);
    expect((res.body as DecisionInputDTO[]).map((input) => input.number)).toEqual([60]);
  });

  it('is enough to calculate the decision', async () => {
    const { viewer, url, decide } = await setUp();
    await decide();
    const res = await client(viewer).get(url);
    const [input] = res.body as DecisionInputDTO[];
    const { evidence, componentCriticality } = input!;
    const result = assessRisk({
      evidence,
      impact: input!.impact,
      componentCriticality,
      policy: DEFAULT_RISK_POLICY,
    });
    expect(result.decision).toBe('BLOCKED');
  });

  it('is empty without decisions and hidden from others', async () => {
    const { viewer, stranger, url } = await setUp();
    const res = await client(viewer).get(url);
    expect([res.status, res.body]).toEqual([200, []]);
    expect((await client(stranger).get(url)).status).toBe(404);
    expect((await client(null).get(url)).status).toBe(401);
  });
});
