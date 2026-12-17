import { beforeAll, describe, expect, it } from 'vitest';
import {
  ChangeAnalysis,
  EvidenceRecord,
  Project,
  PullRequest,
  RiskAssessment,
  ValidationRun,
  type IPullRequest,
} from '../src/db/models';
import { recordAudit } from '../src/modules/audit/service';
import {
  BLOCKED,
  CONTRACT,
  INCOMPLETE,
  READY,
  TESTS,
  contract,
  countQueries,
  reload,
  sha,
  storeApproval,
  storeAssessment,
  storeRun,
} from './pullRequests.fixtures';
import {
  API,
  at,
  explain,
  pullWith,
  push,
  reportOf,
  reviewer,
  setTheStage,
  stage,
  web,
} from './pullRequests.report.helpers';

/** The report while its pull request changes, grows old or has a long history. */

beforeAll(setTheStage);

describe('while something is going on', () => {
  it('a rerun leaves the last result in place until there is a new one', async () => {
    const { pull, stored } = await pullWith(BLOCKED, { at: at('09:03:00') });
    const second = await storeRun(pull, [contract('passed')], {
      at: at('09:20:00'),
      undecided: true,
    });
    await PullRequest.updateOne({ _id: pull._id }, { $set: { pipelineState: 'validating' } });
    const report = await reportOf(pull, reviewer);

    expect(report.risk?.decision).toBe('BLOCKED');
    expect(report.evidence.map((e) => [e.validationRunId, e.status])).toEqual([
      [String(stored!.run._id), 'failed'],
      [String(stored!.run._id), 'passed'],
    ]);
    expect(report.validationRuns.map((run) => [run.id, run.status])).toEqual([
      [String(second.run._id), 'running'],
      [String(stored!.run._id), 'completed'],
    ]);
    expect(report.approvalState.reason).toBe(
      'A validation run is in progress. Wait for its result.',
    );
  });

  it('tells what a late result changed, and who closed it in the end', async () => {
    const { pull, stored } = await pullWith(INCOMPLETE, { at: at('09:03:00') });
    const { run } = stored!;
    await EvidenceRecord.updateOne(
      { validationRunId: run._id, key: TESTS },
      { $set: { status: 'passed' } },
    );
    const late = await storeAssessment(pull, run, { at: at('09:10:00') });
    // It was closed and reopened before.
    for (const name of ['rea', 'olga']) {
      await recordAudit({
        organizationId: pull.organizationId,
        action: 'pull_request.closed',
        actor: { type: 'user', id: String(reviewer.userId), name },
        target: { type: 'pull_request', id: String(pull._id) },
        metadata: { repository: pull.repoFullName, number: pull.number, merged: false },
      });
    }
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { githubState: 'closed', closedAt: at('12:00:00') } },
    );
    const { timeline } = await reportOf(pull);
    expect(timeline.slice(4, 6).map((e) => [e.title, e.detail])).toEqual([
      ['Decision: INCOMPLETE', `Risk score ${stored!.assessment!.score}`],
      ['Assessed again', `INCOMPLETE became READY (score ${late.score})`],
    ]);
    expect(timeline.filter((e) => e.type === 'closed').map((e) => [e.at, e.actor])).toEqual([
      ['2026-12-01T12:00:00.000Z', 'olga'],
      [expect.any(String), 'rea'],
    ]);
  });

  it('a new commit starts with an empty report that remembers the last decision', async () => {
    const { pull, stored } = await pullWith(BLOCKED, { at: at('09:03:00') });
    await explain(pull, stored!, stored!.assessment!);
    const moved = await push(pull, 'fixed');
    const report = await reportOf(moved);
    expect(report).toMatchObject({
      changes: [],
      impact: null,
      impactGraph: null,
      plan: null,
      evidence: [],
      risk: null,
      ai: null,
      comparedWith: [],
      limitations: [],
      earlierDecision: {
        decision: 'BLOCKED',
        score: stored!.assessment!.score,
        headSha: pull.headSha,
        createdAt: '2026-12-01T09:03:00.000Z',
      },
    });
    expect(report.validationRuns).toHaveLength(1);
  });

  it('shows the evidence of a new commit as soon as there is some', async () => {
    const { pull } = await pullWith(BLOCKED, { at: at('09:03:00') });
    const moved = await push(pull, 'fixed');
    const { run, analysis } = await storeRun(moved, [contract('passed')], {
      at: at('10:00:00'),
      undecided: true,
      impact: { affectedComponents: [API] },
    });
    const report = await reportOf(moved);
    expect(report.evidence.map((e) => e.validationRunId)).toEqual([String(run._id)]);
    expect(report.impact).toEqual(analysis.impact);
    expect(report.risk).toBeNull();
    expect(report.earlierDecision?.decision).toBe('BLOCKED');
  });

  it('has no earlier decision when the same commit was only assessed again', async () => {
    const { pull } = await pullWith(BLOCKED);
    await storeRun(pull, READY);
    const report = await reportOf(pull);
    expect(report.risk?.decision).toBe('READY');
    expect(report.earlierDecision).toBeNull();
  });

  it('works for a pull request that nobody has looked at yet', async () => {
    const { pull } = await pullWith(null);
    const report = await reportOf(pull);
    expect(report).toMatchObject({ validationRuns: [], evidence: [], risk: null, approvals: [] });
    expect(report.timeline.map((e) => e.type)).toEqual(['opened']);
  });

  it('shows why the analysis failed', async () => {
    const { pull } = await pullWith(null);
    const pipelineError = 'acme/customer-api could not be read. Connect GitHub again.';
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { pipelineState: 'failed', pipelineError } },
    );
    await recordAudit({
      organizationId: pull.organizationId,
      action: 'pipeline.failed',
      actor: { type: 'system', id: null, name: null },
      target: { type: 'pull_request', id: String(pull._id) },
      metadata: { number: pull.number, headSha: pull.headSha, reason: pipelineError },
    });
    const report = await reportOf(pull);
    expect(report.pullRequest).toMatchObject({ pipelineState: 'failed', pipelineError });
    expect(report.timeline.at(-1)).toMatchObject({
      type: 'pipeline_failed',
      title: 'Analysis failed',
      detail: pipelineError,
    });
  });
});

describe('the explanation', () => {
  it('is left out when the decision has changed since it was written', async () => {
    const { pull, stored } = await pullWith(BLOCKED);
    await explain(pull, stored!, stored!.assessment!);
    expect((await reportOf(pull)).ai?.decisionAtGeneration).toBe('BLOCKED');

    await EvidenceRecord.updateOne(
      { validationRunId: stored!.run._id, key: CONTRACT },
      { $set: { status: 'passed' } },
    );
    const { aiAnalysisId } = (await reload(pull)).latest;
    await storeAssessment(pull, stored!.run);
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { 'latest.aiAnalysisId': aiAnalysisId } },
    );
    const report = await reportOf(pull);
    expect([report.risk?.decision, report.ai]).toEqual(['READY', null]);
  });

  it('is left out when it belongs to another run, whose evidence ids it cites', async () => {
    const { pull, stored } = await pullWith(BLOCKED);
    await explain(pull, stored!, stored!.assessment!);
    const { aiAnalysisId } = (await reload(pull)).latest;
    await storeRun(pull, BLOCKED);
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { 'latest.aiAnalysisId': aiAnalysisId } },
    );
    expect((await reportOf(pull)).ai).toBeNull();
  });
});

describe('the commits it was compared with', () => {
  const compared = async (
    snapshot: { sha: string | null },
    sync: { sha?: string; at: Date | null },
    githubState: IPullRequest['githubState'] = 'open',
  ) => {
    const { pull } = await pullWith(READY, {
      at: at('09:03:00'),
      analysis: {
        snapshots: [
          {
            repositoryId: stage.repository._id,
            repoKey: 'acme/customer-api',
            branch: 'main',
            sha: sha('head-1'),
          },
          {
            repositoryId: web.repository._id,
            repoKey: 'acme/customer-web',
            branch: 'release',
            sha: snapshot.sha,
          },
        ],
      },
    });
    await PullRequest.updateOne({ _id: pull._id }, { $set: { githubState } });
    await Project.updateOne(
      { _id: stage.projectId },
      {
        $set: {
          graphSnapshots: {
            'acme/customer-api': sha('main'),
            ...(sync.sha ? { 'acme/customer-web': sync.sha } : {}),
          },
          graphGeneratedAt: sync.at,
        },
      },
    );
    return (await reportOf(pull)).comparedWith;
  };
  const row = (over: object) => ({
    repositoryId: String(web.repository._id),
    repoFullName: 'acme/customer-web',
    branch: 'release',
    sha: sha('web-1'),
    movedOn: false,
    ...over,
  });

  it('are current as long as the other repository has not moved', async () => {
    const same = await compared({ sha: sha('web-1') }, { sha: sha('web-1'), at: at('12:00:00') });
    expect(same).toEqual([row({})]);
  });

  it('are out of date when a later sync has seen something newer', async () => {
    const newer = await compared({ sha: sha('web-1') }, { sha: sha('web-2'), at: at('12:00:00') });
    expect(newer).toEqual([row({ movedOn: true })]);
  });

  it('are not out of date because of a sync from before the analysis', async () => {
    const older = await compared({ sha: sha('web-1') }, { sha: sha('web-0'), at: at('08:00:00') });
    expect(older).toEqual([row({})]);
  });

  it('do not matter any more once the pull request is merged', async () => {
    const merged = await compared(
      { sha: sha('web-1') },
      { sha: sha('web-2'), at: at('12:00:00') },
      'merged',
    );
    expect(merged).toEqual([row({})]);
  });

  it('are unknown when the repository could not be read or was never synchronised', async () => {
    const unread = await compared({ sha: null }, { sha: sha('web-2'), at: at('12:00:00') });
    expect(unread).toEqual([row({ sha: null })]);
    const unsynced = await compared({ sha: sha('web-1') }, { at: null });
    expect(unsynced).toEqual([row({})]);
  });
});

describe('old and long histories', () => {
  it('keeps the decision after the retention period and says what is gone', async () => {
    const { pull, stored } = await pullWith(BLOCKED);
    await storeApproval(pull, stage.owner, 'override_approve', {
      userName: 'olga',
      assessmentId: stored!.assessment!._id,
      acceptedProblems: [CONTRACT],
    });
    await PullRequest.updateOne(
      { _id: pull._id },
      { $set: { githubState: 'merged', mergedAt: new Date() } },
    );
    const owned = { pullRequestId: pull._id };
    await Promise.all([
      ChangeAnalysis.deleteMany(owned),
      ValidationRun.deleteMany(owned),
      EvidenceRecord.deleteMany(owned),
      RiskAssessment.deleteMany(owned),
    ]);
    const report = await reportOf(pull);
    expect(report.pullRequest.decision).toBe('BLOCKED');
    expect(report).toMatchObject({ evidence: [], validationRuns: [], risk: null, impact: null });
    expect(report.approvalState).toMatchObject({ approvedForRelease: true, validApprovals: 1 });
    expect(report.limitations).toEqual([
      'The evidence behind this decision was deleted after the retention period. The decision itself is kept.',
    ]);
  });

  it('shows the newest 200 runs and says that there were more', async () => {
    const { pull, stored } = await pullWith(READY);
    const { _id, correlationId, ...run } = stored!.run;
    const earlier = Array.from({ length: 205 }, (_, i) => ({
      ...run,
      correlationId: `${correlationId}-${i}`,
      createdAt: new Date(run.createdAt.getTime() - (i + 1) * 60_000),
    }));
    await ValidationRun.insertMany(earlier.slice(0, 199), { timestamps: false });
    const all = await reportOf(pull);
    expect(all.validationRuns).toHaveLength(200);
    expect(all.limitations).toEqual([]);

    await ValidationRun.insertMany(earlier.slice(199), { timestamps: false });
    const report = await reportOf(pull);
    expect(report.validationRuns).toHaveLength(200);
    expect(report.validationRuns[0]!.id).toBe(String(_id));
    expect(report.limitations).toEqual([expect.stringContaining('newest 200 entries')]);
  });
});

describe('the cost of a report', () => {
  it('does not depend on how much there is to show', async () => {
    const { pull: small } = await pullWith([contract('failed')]);
    const checks = Array.from({ length: 60 }, (_, i) =>
      contract(i % 7 === 0 ? 'failed' : 'passed', `contract:${i}`),
    );
    const { pull: large } = await pullWith(checks);
    for (const name of ['second', 'third']) {
      await push(large, name);
      await storeRun(large, checks);
    }
    const now = await reload(large);
    for (let i = 0; i < 12; i++) await storeApproval(now, reviewer, 'request_changes');

    const few = await countQueries(() => reportOf(small));
    const many = await countQueries(async () => {
      const report = await reportOf(now);
      expect([report.evidence.length, report.validationRuns.length]).toEqual([60, 3]);
      expect(report.approvals).toHaveLength(12);
    });
    expect(many).toEqual(few);
    // Two of them find out who is asking.
    expect(few).toEqual([
      'approvals.find',
      'auditlogs.find',
      'changeanalyses.aggregate',
      'changeanalyses.findOne',
      'evidencerecords.find',
      'memberships.findOne',
      'projects.findOne',
      'pullrequests.findOne',
      'releases.findOne',
      'riskassessments.find',
      'riskassessments.findOne',
      'users.findOne',
      'validationruns.find',
    ]);
  });
});
