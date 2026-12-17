import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AnalyticsOverviewDTO } from '@bifrost/shared';
import { Component } from '../src/db/models';
import {
  NOW,
  day,
  decide,
  distribution,
  explanation,
  histogram,
  lookFrom,
  nextNumber,
  overview,
  release,
  type Entry,
} from './analytics.helpers';
import { client, resetDatabase, type TestSession } from './helpers';
import {
  apiKeyClient,
  countQueries,
  createPull,
  createStage,
  join,
  type Stage,
} from './pullRequests.fixtures';

/** One small history that crosses the end of February, and every number that follows from it. */

const API = 'component:acme/customer-api:api';
const WEB = 'component:acme/customer-web:web';
const APP = 'component:acme/mobile:ios:app';

let api: Stage;
let web: Stage;
let viewer: TestSession;

beforeEach(() => lookFrom(NOW));

describe('GET /analytics/overview', () => {
  beforeAll(async () => {
    await resetDatabase();
    api = await createStage();
    web = await createStage({ owner: api.owner, fullName: 'acme/customer-web' });
    viewer = await join(api, 'viewer');
    const rival = await createStage({ fullName: 'acme/mobile' });

    // Ten days up to 5 March, noon, so the window starts on 23 February, noon.
    await decide(api, {
      opened: '2026-02-28T23:00:00Z', // 59.5 minutes, half a minute before March
      decided: '2026-02-28T23:59:30Z',
      decision: 'READY',
      band: 'low',
      coverage: 100,
      evidence: [
        ['api_contract', 'passed'],
        ['tests', 'passed'],
      ],
      affected: [API],
      approvals: ['approve'],
    });
    await decide(api, {
      opened: '2026-03-01T00:00:00Z', // 30 minutes
      decided: '2026-03-01T00:30:00Z',
      decision: 'BLOCKED',
      band: 'high',
      coverage: 50,
      evidence: [
        ['api_contract', 'failed'],
        ['tests', 'passed'],
        ['typecheck', 'passed'],
      ],
      affected: [API, WEB],
      approvals: ['request_changes', 'override_approve', 'block'],
    });
    await decide(api, {
      // Opened and first decided before the window: 1,440 minutes. Its first commit broke two
      // contracts, which still makes it one pull request.
      opened: '2026-02-20T00:00:00Z',
      earlier: {
        decided: '2026-02-21T00:00:00Z',
        evidence: [
          ['api_contract', 'failed'],
          ['api_contract', 'failed'],
        ],
      },
      decided: '2026-03-04T10:00:00Z',
      decision: 'READY_WITH_WARNINGS',
      band: 'moderate',
      coverage: 75,
      evidence: [
        ['api_contract', 'warning'],
        ['tests', 'passed'],
        ['preview', 'skipped'],
      ],
      affected: [API, WEB, APP],
      approvals: ['approve'],
    });
    await decide(api, {
      opened: '2026-03-05T11:00:00Z', // 60 minutes, at the very end of the window
      decided: NOW,
      decision: 'INCOMPLETE',
      band: 'moderate',
      coverage: 24.9,
      evidence: [
        ['tests', 'not_run'],
        ['impact', 'unknown'],
      ],
      affected: [],
    });
    await decide(api, {
      opened: '2026-02-23T11:59:00Z', // 1 minute, at the very beginning of the window
      decided: '2026-02-23T12:00:00Z',
      decision: 'READY',
      band: 'low',
      coverage: null,
      evidence: [['tests', 'passed']],
      affected: [APP],
      pipelineState: 'validating',
    });
    await decide(web, {
      opened: '2026-03-01T09:00:00Z', // 60 minutes
      decided: '2026-03-01T10:00:00Z',
      decision: 'BLOCKED',
      band: 'critical',
      coverage: 0,
      evidence: [['security', 'failed']],
      affected: [WEB],
    });

    // None of these may show up: a second too early, a second too late, undecided, someone else's.
    const noise: Entry = {
      opened: '2026-02-23T11:00:00Z',
      decided: '2026-02-23T11:59:59Z',
      decision: 'BLOCKED',
      band: 'critical',
      coverage: 33,
      evidence: [['api_contract', 'failed']],
      affected: [API],
      approvals: ['approve'],
    };
    await decide(api, noise);
    await decide(api, { ...noise, decided: '2026-03-05T12:00:01Z' });
    await decide(rival, { ...noise, decided: '2026-03-02T00:00:00Z' });
    await createPull(api, { number: nextNumber() });

    await release(api, '2026-02-25T00:00:00Z', 'low', 'healthy');
    await release(api, '2026-02-26T00:00:00Z', 'low', 'pending');
    await release(api, '2026-03-01T00:00:00Z', 'high', 'incident');
    await release(web, '2026-03-02T00:00:00Z', 'high', 'rolled_back');
    await release(api, '2026-03-03T00:00:00Z', 'high', 'healthy');
    await release(api, NOW, 'critical', 'degraded');
    // Merged before anybody looked at it, so it has no band.
    await release(api, '2026-03-03T00:00:00Z', null, 'incident');
    await release(api, '2026-02-23T11:59:59Z', 'moderate', 'incident');
    await release(rival, '2026-03-03T00:00:00Z', 'moderate', 'incident');

    await explanation(api, '2026-03-01T00:00:00Z', [1_200, 400, 0.1, 800]);
    await explanation(api, '2026-03-02T00:00:00Z', [800, 100, 0.2, 1_201]);
    await explanation(web, '2026-03-02T00:00:00Z', null);
    await explanation(api, '2026-02-01T00:00:00Z', [9_999, 9_999, 9, 9_999]);
    await explanation(rival, '2026-03-02T00:00:00Z', [9_999, 9_999, 9, 9_999]);

    const component = {
      paths: ['**'],
      kind: 'backend' as const,
      criticality: 'high' as const,
      source: 'config' as const,
    };
    await Component.create({
      ...component,
      organizationId: api.repository.organizationId,
      projectId: api.projectId,
      repositoryId: api.repository._id,
      repoKey: 'acme/customer-api',
      componentKey: 'api',
      nodeId: API,
      name: 'Customer API',
    });
    await Component.create({
      ...component,
      organizationId: rival.repository.organizationId,
      projectId: rival.projectId,
      repositoryId: rival.repository._id,
      repoKey: 'acme/mobile',
      componentKey: 'ios:app',
      nodeId: APP,
      name: 'Secret app of somebody else',
    });
  });

  it('adds up to the numbers worked out by hand', async () => {
    expect(await overview(viewer, { days: '10' })).toEqual({
      range: { from: '2026-02-23T12:00:00.000Z', to: NOW, days: 10 },
      totals: {
        pullRequests: 6,
        analysed: 5, // one is being validated again
        ready: 2,
        readyWithWarnings: 1,
        blocked: 2,
        incomplete: 1,
        approvals: 3, // two approvals and an override
        releases: 7,
        contractBreaksCaught: 2, // one in its last run, one in the run of an earlier commit
        evidenceRecords: 12, // 2 + 3 + 3 + 2 + 1 + 1, the last run of each
      },
      decisionTrend: [
        day('2026-02-24', { READY: 1 }), // from the afternoon of the 23rd
        day('2026-02-25'),
        day('2026-02-26'),
        day('2026-02-27'),
        day('2026-02-28', { READY: 1 }),
        day('2026-03-01', { BLOCKED: 2 }),
        day('2026-03-02'),
        day('2026-03-03'),
        day('2026-03-04', { READY_WITH_WARNINGS: 1 }),
        day('2026-03-05', { INCOMPLETE: 1 }),
      ],
      validation: {
        successRate: 66.7, // 6 of 9
        byCategory: [
          // One third of the contract checks passed.
          { category: 'api_contract', passed: 1, failed: 1, warning: 1, missing: 0, rate: 33.3 },
          { category: 'tests', passed: 4, failed: 0, warning: 0, missing: 1, rate: 100 },
          { category: 'typecheck', passed: 1, failed: 0, warning: 0, missing: 0, rate: 100 },
          { category: 'security', passed: 0, failed: 1, warning: 0, missing: 0, rate: 0 },
          { category: 'impact', passed: 0, failed: 0, warning: 0, missing: 1, rate: null },
        ],
      },
      meanTimeToDecisionMinutes: 275.1, // 1,650.5 / 6
      decisionMinutes: [60, 1_440, 60, 30, 59.5, 1],
      impactCoverage: {
        average: 50, // (100 + 50 + 75 + 24.9 + 0) / 5 = 49.98
        histogram: histogram(2, 0, 1, 1, 1),
      },
      riskDistribution: distribution(2, 2, 1, 1),
      riskCalibration: [
        { band: 'low', releases: 2, withOutcome: 1, incidents: 0, incidentRate: 0 },
        { band: 'moderate', releases: 0, withOutcome: 0, incidents: 0, incidentRate: null },
        { band: 'high', releases: 3, withOutcome: 3, incidents: 2, incidentRate: 66.7 },
        { band: 'critical', releases: 1, withOutcome: 1, incidents: 0, incidentRate: 0 },
      ],
      topAffectedComponents: [
        { nodeId: API, name: 'Customer API', count: 3 },
        { nodeId: WEB, name: 'customer-web/web', count: 3 },
        { nodeId: APP, name: 'mobile/ios:app', count: 2 },
      ],
      aiUsage: {
        analyses: 3,
        grok: 2,
        deterministic: 1,
        inputTokens: 2_000,
        outputTokens: 500,
        estimatedCostUsd: 0.3,
        avgLatencyMs: 1_001,
      },
    } satisfies AnalyticsOverviewDTO);
  });

  it('can be limited to one project', async () => {
    const all = await overview(viewer, { days: '10', projectId: String(web.projectId) });
    expect(all).toEqual({
      range: { from: '2026-02-23T12:00:00.000Z', to: NOW, days: 10 },
      totals: {
        pullRequests: 1,
        analysed: 1,
        ready: 0,
        readyWithWarnings: 0,
        blocked: 1,
        incomplete: 0,
        approvals: 0,
        releases: 1,
        contractBreaksCaught: 0,
        evidenceRecords: 1,
      },
      decisionTrend: [
        ...['02-24', '02-25', '02-26', '02-27', '02-28'].map((d) => day(`2026-${d}`)),
        day('2026-03-01', { BLOCKED: 1 }),
        ...['03-02', '03-03', '03-04', '03-05'].map((d) => day(`2026-${d}`)),
      ],
      validation: {
        successRate: 0,
        byCategory: [
          { category: 'security', passed: 0, failed: 1, warning: 0, missing: 0, rate: 0 },
        ],
      },
      meanTimeToDecisionMinutes: 60,
      decisionMinutes: [60],
      impactCoverage: { average: 0, histogram: histogram(1) },
      riskDistribution: distribution(0, 0, 0, 1),
      riskCalibration: [
        { band: 'low', releases: 0, withOutcome: 0, incidents: 0, incidentRate: null },
        { band: 'moderate', releases: 0, withOutcome: 0, incidents: 0, incidentRate: null },
        { band: 'high', releases: 1, withOutcome: 1, incidents: 1, incidentRate: 100 },
        { band: 'critical', releases: 0, withOutcome: 0, incidents: 0, incidentRate: null },
      ],
      topAffectedComponents: [{ nodeId: WEB, name: 'customer-web/web', count: 1 }],
      aiUsage: {
        analyses: 1,
        grok: 0,
        deterministic: 1,
        inputTokens: 0,
        outputTokens: 0,
        estimatedCostUsd: 0,
        avgLatencyMs: null,
      },
    } satisfies AnalyticsOverviewDTO);
  });

  it('moves with the window', async () => {
    const lastDay = await overview(viewer, { days: '1' });
    expect(lastDay.totals).toMatchObject({ pullRequests: 1, incomplete: 1, releases: 1 });
    expect(lastDay.decisionTrend).toEqual([day('2026-03-05', { INCOMPLETE: 1 })]);

    // Seen from 1 March, 06:00, the two days before end in the night in which the month changed.
    lookFrom('2026-03-01T06:00:00Z');
    const overnight = await overview(viewer, { days: '2' });
    expect(overnight.decisionTrend).toEqual([
      day('2026-02-28', { READY: 1 }),
      day('2026-03-01', { BLOCKED: 1 }),
    ]);
  });

  it('covers 30 days unless told otherwise', async () => {
    const { range, decisionTrend } = await overview(viewer);
    expect(range).toEqual({ from: '2026-02-03T12:00:00.000Z', to: NOW, days: 30 });
    expect(decisionTrend).toHaveLength(30);
  });

  it('asks the database as often for much as for nothing', async () => {
    const quiet = await createStage();
    const nothing = await countQueries(() => overview(quiet.owner));
    const much = await countQueries(() => overview(viewer, { days: '365' }));
    expect(much).toEqual(nothing);
    expect(nothing).toContain('pullrequests.aggregate');
  });
});

describe('who may see it', () => {
  it.each(['0', '-3', '366', '1.5', 'x', ''])('refuses %j days', async (days) => {
    const res = await client(viewer).get(`/api/v1/analytics/overview?days=${days}`);
    expect(res.status).toBe(400);
  });

  it('viewers and keys with the scope, and only for projects of their own', async () => {
    const url = '/api/v1/analytics/overview';
    expect((await client(null).get(url)).status).toBe(401);
    const reader = await apiKeyClient(api, ['analytics:read']);
    const answer = await reader.get(`${url}?days=10`);
    expect([answer.status, answer.body.totals.pullRequests]).toEqual([200, 6]);
    const stranger = await apiKeyClient(api, ['pull_requests:read', 'outcomes:write']);
    expect((await stranger.get(url)).status).toBe(403);

    const rival = await createStage();
    const foreign = `${url}?projectId=${String(api.projectId)}`;
    expect((await client(rival.owner).get(foreign)).status).toBe(404);
    expect((await client(viewer).get(`${url}?projectId=x`)).status).toBe(400);
  });
});
