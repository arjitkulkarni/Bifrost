import { describe, expect, it } from 'vitest';
import { Types } from 'mongoose';
import { DEFAULT_RISK_POLICY, type RiskPolicy } from '@bifrost/shared';
import type { IApproval, IPullRequest } from '../src/db/models';
import type { RunForReport } from '../src/modules/pullRequests/mappers';
import {
  buildTimeline,
  type AssessmentForTimeline,
  type LogEntry,
  type TimelineFacts,
} from '../src/modules/pullRequests/timeline';
import { sha } from './pullRequests.fixtures';

/** The timeline is worked out from other records, so its rules can be tried without a database. */

const at = (time: string) => new Date(`2026-12-01T${time}Z`);
const FIRST = sha('first');
const SECOND = sha('second');

const pull = (overrides: Partial<IPullRequest> = {}) =>
  ({
    number: 184,
    author: 'ada',
    baseBranch: 'main',
    headBranch: 'rename-field',
    headSha: FIRST,
    githubState: 'open',
    openedAt: at('09:00:00'),
    updatedAt: at('18:00:00'),
    closedAt: null,
    mergedAt: null,
    ...overrides,
  }) as IPullRequest;

const run = (overrides: Partial<RunForReport> = {}) =>
  ({
    headSha: FIRST,
    status: 'completed',
    checksPlanned: 3,
    checksCompleted: 3,
    startedAt: at('09:02:00'),
    finishedAt: at('09:05:00'),
    createdAt: at('09:01:00'),
    updatedAt: at('09:06:00'),
    error: null,
    ...overrides,
  }) as RunForReport;

const runId = new Types.ObjectId();
const assessment = (
  time: string,
  decision: AssessmentForTimeline['decision'],
  score: number,
  overrides: Partial<AssessmentForTimeline> = {},
): AssessmentForTimeline => ({
  _id: new Types.ObjectId(),
  validationRunId: runId,
  headSha: FIRST,
  decision,
  score,
  policy: DEFAULT_RISK_POLICY,
  createdAt: at(time),
  ...overrides,
});

const log = (
  action: string,
  time: string,
  metadata: Record<string, unknown> = {},
  actor: LogEntry['actor'] = { type: 'webhook', id: null, name: 'github' },
): LogEntry => ({ action, metadata, actor, createdAt: at(time) });

const build = (facts: Partial<TimelineFacts> = {}) =>
  buildTimeline({
    pullRequest: pull(),
    log: [],
    analyses: [],
    runs: [],
    assessments: [],
    approvals: [],
    release: null,
    ...facts,
  });

/** Everything after the opening, which is always the first event. */
const rest = (facts: Partial<TimelineFacts>) => build(facts).slice(1);

describe('the timeline', () => {
  it('begins with the opening', () => {
    expect(build()).toEqual([
      {
        at: '2026-12-01T09:00:00.000Z',
        type: 'opened',
        title: 'Opened #184',
        detail: 'rename-field into main',
        actor: 'ada',
      },
    ]);
  });

  it('puts everything in the order of time, whatever kind of event it is', () => {
    const second = { validationRunId: new Types.ObjectId(), headSha: SECOND };
    const events = rest({
      log: [log('pull_request.synchronized', '12:00:00', { headSha: SECOND })],
      analyses: [
        { headSha: FIRST, createdAt: at('09:01:00'), changedFiles: 2, affectedComponents: 1 },
        { headSha: SECOND, createdAt: at('12:01:00'), changedFiles: 2, affectedComponents: 1 },
      ],
      runs: [
        run(),
        run({ headSha: SECOND, startedAt: at('12:02:00'), finishedAt: at('12:05:00') }),
      ],
      assessments: [
        assessment('09:05:01', 'BLOCKED', 80),
        assessment('12:05:01', 'READY', 4, second),
      ],
      approvals: [
        { action: 'block', comment: '', userName: 'rea', createdAt: at('10:00:00') } as IApproval,
      ],
    });
    expect(events.map((e) => `${e.at.slice(11, 16)} ${e.type}`)).toEqual([
      '09:01 analysis',
      '09:02 validation_started',
      '09:05 validation_finished',
      '09:05 decision',
      '10:00 approval',
      '12:00 commit',
      '12:01 analysis',
      '12:02 validation_started',
      '12:05 validation_finished',
      '12:05 decision',
    ]);
  });

  it('puts events of the same moment in the order of cause and effect', () => {
    const same = at('10:00:00');
    const events = build({
      pullRequest: pull({ openedAt: same, githubState: 'merged', mergedAt: same }),
      log: [
        log('pipeline.failed', '10:00:00', { reason: 'GitHub did not answer' }),
        log('pull_request.synchronized', '10:00:00', { headSha: FIRST }),
      ],
      analyses: [{ headSha: FIRST, createdAt: same, changedFiles: 1, affectedComponents: 0 }],
      runs: [run({ startedAt: same, finishedAt: same })],
      assessments: [assessment('10:00:00', 'READY', 4)],
      approvals: [
        { action: 'approve', comment: '', userName: 'rea', createdAt: same } as IApproval,
      ],
      release: {
        outcome: 'healthy',
        outcomeNote: '',
        outcomeRecordedAt: same,
        outcomeRecordedBy: 'olga',
      },
    });
    expect(events.map((e) => e.type)).toEqual([
      'opened',
      'commit',
      'analysis',
      'validation_started',
      'validation_finished',
      'pipeline_failed',
      'decision',
      'approval',
      'merged',
      'outcome',
    ]);
  });

  it('names a new commit, and a person only when a person is known', () => {
    const events = rest({
      log: [
        log('pull_request.synchronized', '09:10:00', { headSha: SECOND, message: 'Keep name' }),
        log(
          'pull_request.synchronized',
          '09:20:00',
          { headSha: FIRST },
          { type: 'user', id: '1', name: 'grace' },
        ),
      ],
    });
    expect(events).toEqual([
      {
        at: '2026-12-01T09:10:00.000Z',
        type: 'commit',
        title: `New commit ${SECOND.slice(0, 7)}`,
        detail: 'Keep name',
      },
      {
        at: '2026-12-01T09:20:00.000Z',
        type: 'commit',
        title: `New commit ${FIRST.slice(0, 7)}`,
        actor: 'grace',
      },
    ]);
  });

  it('counts in the singular where there is one', () => {
    const analysis = { headSha: FIRST, createdAt: at('09:01:00') };
    const short = FIRST.slice(0, 7);
    expect(
      rest({
        analyses: [
          { ...analysis, changedFiles: 1, affectedComponents: 1 },
          { ...analysis, changedFiles: 12, affectedComponents: 0 },
        ],
        runs: [run({ status: 'queued', checksPlanned: 1 })],
      }).map((e) => e.detail),
    ).toEqual([
      `1 changed file in ${short}, 1 affected component`,
      `12 changed files in ${short}, 0 affected components`,
      `1 check for ${short}`,
    ]);
  });
});

describe('a run in the timeline', () => {
  const events = (overrides: Partial<RunForReport>) =>
    rest({ runs: [run(overrides)] }).map((e) => [e.at.slice(11, 19), e.type, e.title, e.detail]);
  const started = ['09:02:00', 'validation_started', 'Validation started'];
  const detail = `3 checks for ${FIRST.slice(0, 7)}`;

  it.each(['queued', 'running'] as const)('has no end while it is %s', (status) => {
    expect(events({ status, finishedAt: null })).toEqual([[...started, detail]]);
  });

  it('that was only queued started when it was created', () => {
    expect(events({ status: 'queued', startedAt: null })[0]![0]).toBe('09:01:00');
  });

  it.each([
    ['completed', null, 'validation_finished', 'Validation finished', ''],
    ['failed', 'No runner', 'validation_failed', 'Validation failed', '. No runner'],
    [
      'timed_out',
      'No result in 20 min',
      'validation_failed',
      'Validation timed out',
      '. No result in 20 min',
    ],
    ['cancelled', null, 'validation_cancelled', 'Validation cancelled', ''],
  ] as const)('that is %s says how it ended', (status, error, type, title, why) => {
    expect(events({ status, error, checksCompleted: 2 })).toEqual([
      [...started, detail],
      ['09:05:00', type, title, `2 of 3 checks gave a result${why}`],
    ]);
  });

  it('without an end time ended when it was last changed', () => {
    expect(events({ status: 'cancelled', finishedAt: null })[1]![0]).toBe('09:06:00');
  });

  it('that failed is not reported a second time by the job that was given up', () => {
    const failure = (reason: string) => log('pipeline.failed', '09:05:00', { reason });
    const types = (reason: string) =>
      rest({
        runs: [run({ status: 'failed', error: 'No runner' })],
        log: [failure(reason)],
      }).map((e) => e.type);
    expect(types('No runner')).toEqual(['validation_started', 'validation_failed']);
    expect(types('GitHub did not answer')).toEqual([
      'validation_started',
      'validation_failed',
      'pipeline_failed',
    ]);
  });
});

describe('a decision in the timeline', () => {
  const stricter: RiskPolicy = { ...DEFAULT_RISK_POLICY, blockAtScore: 40 };
  const titles = (...assessments: AssessmentForTimeline[]) =>
    rest({ assessments }).map((e) => [e.type, e.title, e.detail]);

  it('is one per run', () => {
    expect(
      titles(
        assessment('09:05:00', 'BLOCKED', 61),
        assessment('10:05:00', 'READY', 4, { validationRunId: new Types.ObjectId() }),
      ),
    ).toEqual([
      ['decision', 'Decision: BLOCKED', 'Risk score 61'],
      ['decision', 'Decision: READY', 'Risk score 4'],
    ]);
  });

  it('is not repeated when the same run is assessed again with the same result', () => {
    expect(
      titles(assessment('09:05:00', 'READY', 4), assessment('09:06:00', 'READY', 4)),
    ).toHaveLength(1);
  });

  it('tells a changed policy from changed evidence', () => {
    expect(
      titles(
        assessment('09:05:00', 'READY_WITH_WARNINGS', 45),
        assessment('09:06:00', 'BLOCKED', 45, { policy: stricter }),
        assessment('09:07:00', 'BLOCKED', 52, { policy: stricter }),
      ),
    ).toEqual([
      ['decision', 'Decision: READY_WITH_WARNINGS', 'Risk score 45'],
      ['reassessed', 'Risk policy changed', 'READY_WITH_WARNINGS became BLOCKED (score 45)'],
      ['reassessed', 'Assessed again', 'Still BLOCKED, the score went from 45 to 52'],
    ]);
  });

  it('does not depend on the order in which the policy was stored', () => {
    const { version, ...others } = DEFAULT_RISK_POLICY;
    const [, again] = titles(
      assessment('09:05:00', 'READY', 4),
      assessment('09:06:00', 'READY', 9, { policy: { ...others, version } }),
    );
    expect(again![1]).toBe('Assessed again');
  });
});

describe('the end in the timeline', () => {
  const rea: LogEntry['actor'] = { type: 'user', id: '1', name: 'rea' };
  const closings = (facts: Partial<TimelineFacts>) =>
    rest(facts).map((e) => [e.at.slice(11, 19), e.type, e.title, e.actor ?? null]);

  it('has the time of the source and the person from the log', () => {
    expect(
      closings({
        pullRequest: pull({ githubState: 'merged', mergedAt: at('12:00:00') }),
        log: [log('pull_request.closed', '12:00:07', { merged: true }, rea)],
      }),
    ).toEqual([['12:00:00', 'merged', 'Merged into main', 'rea']]);
  });

  it('does not call the webhook a person', () => {
    expect(
      closings({
        pullRequest: pull({ githubState: 'closed', closedAt: at('12:00:00') }),
        log: [log('pull_request.closed', '12:00:07', { merged: false })],
      }),
    ).toEqual([['12:00:00', 'closed', 'Closed without merging', null]]);
  });

  it('is there even when nobody recorded it', () => {
    expect(closings({ pullRequest: pull({ githubState: 'closed' }) })).toEqual([
      ['18:00:00', 'closed', 'Closed without merging', null],
    ]);
  });

  it('remembers that it was closed and opened again', () => {
    const first = log('pull_request.closed', '10:00:00', { merged: false }, rea);
    expect(closings({ log: [first] })).toEqual([
      ['10:00:00', 'closed', 'Closed without merging', 'rea'],
    ]);
    expect(
      closings({
        pullRequest: pull({ githubState: 'merged', mergedAt: at('12:00:00') }),
        log: [first, log('pull_request.closed', '12:00:07', { merged: true })],
      }),
    ).toEqual([
      ['10:00:00', 'closed', 'Closed without merging', 'rea'],
      ['12:00:00', 'merged', 'Merged into main', null],
    ]);
  });

  it('mentions an outcome only after somebody recorded one', () => {
    const release = {
      outcome: 'pending' as const,
      outcomeNote: '',
      outcomeRecordedAt: null,
      outcomeRecordedBy: null,
    };
    expect(rest({ release })).toEqual([]);
  });
});

it('cuts a long text where it would fill the page', () => {
  const [event] = rest({
    approvals: [
      {
        action: 'block',
        comment: `  ${'x'.repeat(2_000)}`,
        userName: 'rea',
        createdAt: at('09:30:00'),
      } as IApproval,
    ],
  });
  expect(event!.detail).toHaveLength(500);
  expect(event!.detail!.endsWith('x…')).toBe(true);
});
