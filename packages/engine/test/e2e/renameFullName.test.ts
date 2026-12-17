import { nodeId } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import {
  API,
  apiFiles,
  applyEdits,
  assess,
  edit,
  evidence,
  HEAD_SHA,
  linesWith,
  openPullRequest,
  outcome,
  scenario,
  summary,
  WEB,
  webFiles,
} from './project';

/**
 * The reference case of the product, run on the sources in examples/: the API renames `name` to
 * `fullName`, the web app still reads `user.name`, and both repositories are green on their own.
 */

const SERVICE = 'src/services/userService.ts';
const MIGRATION = 'migrations/20261212090000-rename-user-name.js';
const CARD = 'src/components/UserCard.tsx';
const LIST = 'src/components/UserList.tsx';
const CLIENT = 'src/api/users.ts';

const ONE = `contract:GET /api/users/:param:${WEB}/${CLIENT}`;
const MANY = `contract:GET /api/users:${WEB}/${CLIENT}`;
const MIGRATION_KEY = `migration:${API}/${MIGRATION}`;
const WEB_COMPONENT = nodeId.component(WEB, 'web');
const API_COMPONENT = nodeId.component(API, 'api');

const breaking = openPullRequest(scenario('breaking'));
const fix = openPullRequest(scenario('fix'));

describe('the breaking rename', () => {
  const { result, head } = breaking;

  it('is proven by contract evidence for both endpoints', () => {
    expect(summary(result)).toEqual({
      [ONE]: 'failed',
      [MANY]: 'failed',
      [`impact:${API}`]: 'passed',
      [MIGRATION_KEY]: 'warning',
      [`schema:${API}/users`]: 'passed',
    });
    expect(outcome(evidence(result, ONE))).toBe('failed/critical/required');
    expect(outcome(evidence(result, MANY))).toBe('failed/critical/required');
  });

  it('cites the producer line and every line that reads the field', () => {
    const found = evidence(result, ONE);
    const [producerLine] = linesWith(head[SERVICE], '  fullName: string;');
    expect(found.source).toMatchObject({
      repoKey: API,
      file: SERVICE,
      line: producerLine,
      headSha: HEAD_SHA,
    });
    const reads = [
      ...linesWith(webFiles[CARD], 'user.name').map((line) => ({ file: CARD, line })),
      ...linesWith(webFiles[LIST], 'user.name').map((line) => ({ file: LIST, line })),
    ];
    expect(reads).toHaveLength(3);
    expect(found.details).toMatchObject({
      endpointKey: `${API} GET /api/users/:param`,
      consumer: { repoKey: WEB, file: CLIENT },
      producer: { repoKey: API, file: SERVICE, line: producerLine },
      missingReads: [{ field: 'name', locations: reads.map((r) => ({ repoKey: WEB, ...r })) }],
      possibleRenames: [{ from: 'name', to: 'fullName' }],
      confidence: 'inferred',
    });
    for (const { file, line } of reads) expect(found.summary).toContain(`${WEB} ${file}:${line}`);
    expect(found.summary).toContain(`${API} ${SERVICE}:${producerLine}`);
    expect(found.summary).toContain('Possible rename: name → fullName');
    expect(found.details.before).toContain('name: string');
    expect(found.details.after).not.toContain(' name: string');
    expect(found.reproduce?.description).toContain(SERVICE);
  });

  it('reports the same change in both contracts', () => {
    expect(
      result.contractChanges.map((c) => [c.endpointKey, c.change, c.removedFields, c.addedFields]),
    ).toEqual([
      [`${API} GET /api/users`, 'modified', ['items.name'], ['items.fullName']],
      [`${API} GET /api/users/:param`, 'modified', ['name'], ['fullName']],
    ]);
  });

  it('reaches the web app through the endpoint', () => {
    expect(result.impact.affectedComponents).toEqual([API_COMPONENT, WEB_COMPONENT]);
    const card = result.impact.impacted.find((n) => n.nodeId === nodeId.module(WEB, CARD))!;
    expect(card.path[0]).toMatch(/^endpoint:acme\/customer-api:GET \/api\/users/);
    expect(card.via).toEqual(['consumes']);
    const overview = evidence(result, `impact:${API}`);
    expect(overview.title).toContain(`the change reaches ${WEB}`);
    expect(overview.details).toMatchObject({
      repositories: [API, WEB],
      crossedThrough: ['GET /api/users', 'GET /api/users/:param'],
      unresolved: [],
    });
  });

  it('has read the migration but does not claim that it ran', () => {
    const found = evidence(result, MIGRATION_KEY);
    expect(found.source?.line).toBe(linesWith(head[MIGRATION], "{ name: 'fullName' }")[0]);
    expect(found.summary).toContain('was read, not executed');
    expect(found.details).toMatchObject({ executed: false, hasDown: true });
  });

  it('plans the checks of the API only, with the test that covers the change', () => {
    expect(result.plan.checks.map((c) => [c.checkId, c.command, c.testFiles])).toEqual([
      [`runner:${API}:typecheck`, 'npm run typecheck', undefined],
      [`runner:${API}:unit_tests`, 'npm test', ['tests/users.test.ts']],
      [`runner:${API}:migration_up_down`, 'npm run migrate:check', undefined],
    ]);
    expect(result.plan.notes.join(' ')).toContain(
      `${WEB} (Accounts web app) is affected, but this pull request does not change its code`,
    );
    // Consumer files that only pass the value on were not compared by any check.
    expect(result.plan.unvalidatedNodeIds).toEqual([
      nodeId.module(WEB, 'src/components/App.tsx'),
      nodeId.module(WEB, 'src/main.tsx'),
    ]);
  });

  it('is BLOCKED although every test, the type check and the migration passed', () => {
    const assessment = assess(breaking);
    expect(assessment.decision).toBe('BLOCKED');
    expect(assessment.gates.filter((g) => !g.passed).map((g) => g.gateId)).toEqual([
      'breaking-contract',
    ]);
    expect(assessment.decisionReasons[0]).toContain('breaking-contract');
    expect(assessment.decisionReasons[0]).toContain(assessment.idOf(ONE));
    expect(assessment.factors.find((f) => f.key === 'T')).toMatchObject({ score: 0 });
    expect(assessment.factors.find((f) => f.key === 'C')).toMatchObject({ score: 100 });
    expect(assessment.impactCoverage.failedComponents).toContain(WEB_COMPONENT);
    expect(assessment.missingRequired).toEqual([]);
  });

  it('stays BLOCKED when the runner reports nothing', () => {
    const assessment = assess(breaking, {
      typecheck: 'not_run',
      unit_tests: 'not_run',
      migration_up_down: 'not_run',
    });
    expect(assessment.decision).toBe('BLOCKED');
    expect(assessment.missingRequired).toHaveLength(3);
  });

  it('has nothing left that it could not see', () => {
    expect(result.limitations).toEqual([]);
    expect(result.impact.limitations).toEqual([]);
  });
});

describe('the additive fix', () => {
  const { result, head } = fix;

  it('passes both contracts and says what was compared', () => {
    for (const key of [ONE, MANY]) {
      const found = evidence(result, key);
      expect(outcome(found)).toBe('passed/info/required');
      expect(found.details).toMatchObject({ missingReads: [], removedFields: [] });
    }
    expect(evidence(result, ONE).summary).toContain('email, id, name and plan');
    expect(result.contractChanges.map((c) => [c.removedFields, c.addedFields])).toEqual([
      [[], ['items.fullName']],
      [[], ['fullName']],
    ]);
  });

  it('is not blocked; only the data migration still asks for attention', () => {
    const assessment = assess(fix);
    expect(assessment.decision).toBe('READY_WITH_WARNINGS');
    expect(assessment.gates.every((g) => g.passed)).toBe(true);
    expect(assessment.decisionReasons).toHaveLength(1);
    expect(assessment.decisionReasons[0]).toContain(assessment.idOf(MIGRATION_KEY));
    expect(assessment.impactCoverage).toMatchObject({ percent: 100, uncoveredComponents: [] });
    expect(assessment.score).toBeLessThan(assess(breaking).score);
  });

  it('still blocks when a required check fails', () => {
    expect(assess(fix, { unit_tests: 'failed' }).decision).toBe('BLOCKED');
    expect(assess(fix, { migration_up_down: 'failed' }).decision).toBe('BLOCKED');
    expect(assess(fix, { unit_tests: 'not_run' }).decision).toBe('INCOMPLETE');
  });

  it('is the same head whether it is copied over the demo or over the breaking version', () => {
    expect(applyEdits(breaking.head, scenario('fix'))).toEqual(head);
    expect(Object.keys(scenario('fix'))).toEqual(Object.keys(scenario('breaking')));
  });

  it('is READY when only a field is added to the response', () => {
    const additive = openPullRequest(
      edit(
        apiFiles,
        SERVICE,
        ['  id: string;\n  name: string;', '  id: string;\n  name: string;\n  fullName: string;'],
        ['    name: doc.name,\n', '    name: doc.name,\n    fullName: doc.name,\n'],
      ),
    );
    expect(summary(additive.result)).toEqual({
      [ONE]: 'passed',
      [MANY]: 'passed',
      [`impact:${API}`]: 'passed',
    });
    expect(assess(additive)).toMatchObject({ decision: 'READY', unknowns: [] });
  });
});
