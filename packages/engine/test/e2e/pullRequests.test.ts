import { nodeId } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import {
  API,
  apiFiles,
  assess,
  edit,
  evidence,
  linesWith,
  openPullRequest,
  outcome,
  summary,
  WEB,
  webFiles,
} from './project';

/** Other kinds of pull requests against the same two demo repositories. */

const ROUTES = 'src/routes/users.ts';
const SERVICE = 'src/services/userService.ts';
const CLIENT = 'src/api/users.ts';
const CARD = 'src/components/UserCard.tsx';
const ONE = `contract:GET /api/users/:param:${WEB}/${CLIENT}`;
const MANY = `contract:GET /api/users:${WEB}/${CLIENT}`;

describe('a pull request that only touches the web app', () => {
  it('compares the edited consumer with the unchanged API and runs only web checks', () => {
    const pr = openPullRequest(
      edit(webFiles, CARD, [
        '<article aria-labelledby',
        '<article className="card" aria-labelledby',
      ]),
      { repo: WEB },
    );
    expect(summary(pr.result)).toEqual({
      [ONE]: 'passed',
      [MANY]: 'passed',
      [`impact:${WEB}`]: 'passed',
    });
    expect(pr.result.contractChanges).toEqual([]);
    expect(pr.result.impact.affectedComponents).toEqual([nodeId.component(WEB, 'web')]);
    expect(pr.result.plan.checks.map((c) => c.checkId)).toEqual([
      `runner:${WEB}:typecheck`,
      `runner:${WEB}:unit_tests`,
      `runner:${WEB}:build`,
    ]);
    expect(evidence(pr.result, `impact:${WEB}`).title).toBe(
      `Every changed file was traced within ${WEB}`,
    );
    expect(assess(pr).decision).toBe('READY');
  });

  it('plans a preview check only when a preview provider is connected', () => {
    const edits = edit(webFiles, 'bifrost.config.json', [
      '"version": 1,',
      '"version": 1,\n  "preview": { "routes": [{ "path": "/" }] },',
    ]);
    const checksWhen = (previewConfigured: boolean) =>
      openPullRequest(edits, { repo: WEB, previewConfigured }).result.plan.checks.map(
        (c) => c.checkId,
      );
    expect(checksWhen(true)).toContain(`preview:${WEB}`);
    expect(checksWhen(false)).not.toContain(`preview:${WEB}`);
  });

  it('fails when the web app starts to read a field that the API does not send', () => {
    const pr = openPullRequest(
      {
        ...edit(webFiles, CLIENT, ['  email: string;', '  email: string;\n  phone: string;']),
        ...edit(webFiles, CARD, [
          "      <p>{user.plan === 'pro'",
          "      <p>{user.phone}</p>\n      <p>{user.plan === 'pro'",
        ]),
      },
      { repo: WEB },
    );
    const found = evidence(pr.result, ONE);
    expect(outcome(found)).toBe('failed/critical/required');
    expect(found.details.missingReads).toMatchObject([
      {
        field: 'phone',
        locations: [{ repoKey: WEB, file: CARD, line: linesWith(pr.head[CARD], 'user.phone')[0] }],
      },
    ]);
    // The problem is in the pull request, so that is the place to open.
    expect(found.source).toMatchObject({ repoKey: WEB, file: CARD });
    expect(assess(pr).decision).toBe('BLOCKED');
  });

  it('warns about a call that no connected repository answers', () => {
    const pr = openPullRequest(
      {
        'src/api/teams.ts':
          "import { getJson } from '../lib/http.ts';\n\nexport const listTeams = () => getJson<{ items: string[] }>('/api/teams');\n",
      },
      { repo: WEB },
    );
    const found = evidence(pr.result, `contract:GET /api/teams:${WEB}/src/api/teams.ts`);
    expect(outcome(found)).toBe('warning/medium/optional');
    expect(assess(pr).decision).toBe('READY_WITH_WARNINGS');
  });
});

describe('a pull request that only touches documentation', () => {
  const pr = openPullRequest({ 'README.md': '# Accounts API\n', 'docs/usage.md': 'How to.\n' });

  it('changes nothing, produces no evidence and plans no checks', () => {
    expect(pr.result.staticEvidence).toEqual([]);
    expect(pr.result.impact).toMatchObject({ changed: [], impacted: [], affectedComponents: [] });
    expect(pr.result.plan.checks).toEqual([]);
    expect(pr.result.plan.unvalidatedNodeIds).toEqual([]);
    expect(pr.result.plan.notes).toEqual([
      `No code in ${API} is affected by this change, so no checks are planned.`,
    ]);
  });

  it('is never called READY without a single check', () => {
    const assessment = assess(pr);
    expect(assessment.decision).toBe('INCOMPLETE');
    expect(assessment.score).toBe(0);
    expect(assessment.impactCoverage.percent).toBeNull();
  });
});

describe('a pull request that removes an endpoint', () => {
  const source = apiFiles[ROUTES]!;
  const start = source.indexOf("usersRouter.get('/:id'");
  const withoutDetail = { [ROUTES]: `${source.slice(0, start).trimEnd()}\n` };

  it('fails for the app that still calls it, with the former route and the call', () => {
    const pr = openPullRequest(withoutDetail);
    expect(pr.result.contractChanges).toMatchObject([
      { endpointKey: `${API} GET /api/users/:param`, change: 'removed' },
    ]);
    const found = evidence(pr.result, ONE);
    expect(outcome(found)).toBe('failed/critical/required');
    expect(found.source).toMatchObject({
      repoKey: API,
      file: ROUTES,
      line: linesWith(source, "usersRouter.get('/:id'")[0],
    });
    expect(found.details).toMatchObject({
      change: 'removed',
      after: 'endpoint removed',
      consumer: { file: CLIENT, line: linesWith(webFiles[CLIENT], 'getJson<User>(')[0] },
    });
    expect(found.summary).toContain(
      `${WEB} ${CLIENT}:${linesWith(webFiles[CLIENT], '/api/users/')[0]}`,
    );
    expect(assess(pr).decision).toBe('BLOCKED');
  });

  it('still finds the web app, although the head graph has no edge to it any more', () => {
    const { result } = openPullRequest(withoutDetail);
    const gone = nodeId.endpoint(API, 'GET', '/api/users/:param');
    expect(result.graph.nodes.some((n) => n.id === gone)).toBe(false);
    expect(
      result.impact.impacted.find((n) => n.nodeId === nodeId.module(WEB, CLIENT))?.path[0],
    ).toMatch(/^endpoint:/);
    expect(result.impact.affectedComponents).toContain(nodeId.component(WEB, 'web'));
    expect(evidence(result, `impact:${API}`).details.crossedThrough).toContain(
      'GET /api/users/:param',
    );
  });

  it('fails for both endpoints when the whole router file is deleted', () => {
    const pr = openPullRequest({
      [ROUTES]: null,
      ...edit(
        apiFiles,
        'src/app.ts',
        ["import { usersRouter } from './routes/users.ts';\n", ''],
        ["  app.use('/api/users', usersRouter);\n\n", ''],
      ),
    });
    expect(outcome(evidence(pr.result, ONE))).toBe('failed/critical/required');
    expect(outcome(evidence(pr.result, MANY))).toBe('failed/critical/required');
    expect(pr.result.impact.changed).toContainEqual({
      nodeId: nodeId.module(API, ROUTES),
      reason: 'file_removed',
    });
  });

  it('only warns when nobody is known to call it', () => {
    const health = `  app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
  });

`;
    const pr = openPullRequest(edit(apiFiles, 'src/app.ts', [health, '']));
    const found = evidence(pr.result, `contract:GET /api/health:${API}:no-known-consumer`);
    expect(outcome(found)).toBe('warning/medium/optional');
    expect(found.summary).toContain('external consumers may exist');
    expect(assess(pr).decision).toBe('READY_WITH_WARNINGS');
  });
});

describe('a pull request with a destructive migration', () => {
  const file = 'migrations/20261213000000-drop-email.js';
  const migration = `export async function up(db) {
  await db.collection('users').updateMany({}, { $unset: { email: '' } });
}

export async function down(db) {
  await db.collection('users').updateMany({}, { $set: { email: '' } });
}
`;

  it('fails when the code still uses the field, citing the step and the use', () => {
    const pr = openPullRequest({ [file]: migration });
    const found = evidence(pr.result, `migration:${API}/${file}`);
    expect(found.status).toBe('failed');
    expect(found.required).toBe(true);
    expect(found.source).toMatchObject({ file, line: 2 });
    const [model] = linesWith(apiFiles['src/models/User.ts'], 'mongoose.model<UserRecord>');
    expect(found.summary).toMatch(/users\.email/);
    expect(found.summary).toContain(`src/models/User.ts:${model}`);
    expect(assess(pr).decision).toBe('BLOCKED');
    // A dry run on fixtures only shows that the step runs, not that the code survives it.
    expect(assess(pr, { migration_up_down: 'passed' }).decision).toBe('BLOCKED');
  });

  it('is incomplete, not ready, when the migration cannot be read', () => {
    const pr = openPullRequest({
      [file]: `import { run } from 'some-migration-tool';

export async function up(db) {
  await run(db, process.argv[2]);
}

export async function down() {}
`,
    });
    const found = evidence(pr.result, `migration:${API}/${file}`);
    expect(found.status).toBe('unknown');
    expect(found.required).toBe(true);
    expect(assess(pr).decision).toBe('INCOMPLETE');
  });
});

describe('a pull request that needs a new environment variable', () => {
  const useKey = edit(apiFiles, 'src/server.ts', [
    'const port = Number(process.env.PORT ?? 3000);',
    "const port = Number(process.env.PORT ?? 3000);\nconst region = process.env.REGION ?? 'eu';\nconsole.log(region);",
  ]);
  const declare = edit(apiFiles, 'bifrost.config.json', [
    '"required": ["MONGODB_URI"]',
    '"required": ["MONGODB_URI", "REGION"]',
  ]);
  const key = `environment:${API}:REGION`;

  it('warns when it is not declared', () => {
    const pr = openPullRequest(useKey);
    expect(outcome(evidence(pr.result, key))).toBe('warning/medium/optional');
  });

  it('fails when it is declared but missing where the code will run', () => {
    const pr = openPullRequest({ ...useKey, ...declare });
    const found = evidence(pr.result, key);
    expect(outcome(found)).toBe('failed/high/required');
    expect(found.details.missingIn).toEqual(['preview', 'production']);
    expect(found.source).toMatchObject({
      file: 'src/server.ts',
      line: linesWith(pr.head['src/server.ts'], 'process.env.REGION')[0],
    });
  });

  it('uses the names that a deployment provider reports', () => {
    const names = ['MONGODB_URI', 'REGION'];
    const pr = openPullRequest(
      { ...useKey, ...declare },
      { environmentKeys: { [API]: { preview: names, production: names } } },
    );
    expect(evidence(pr.result, key).status).toBe('passed');
  });
});

describe('gaps in what could be read', () => {
  it('warns when a changed file has a syntax error', () => {
    const broken = edit(apiFiles, SERVICE, [
      'export function toUserResponse(doc',
      'export function (doc',
    ]);
    const { result } = openPullRequest(broken);
    const overview = evidence(result, `impact:${API}`);
    expect(outcome(overview)).toBe('warning/medium/optional');
    expect(overview.source).toMatchObject({ repoKey: API, file: SERVICE });
    expect(overview.details.unresolved).toMatchObject([{ repoKey: API, file: SERVICE }]);
    expect(result.limitations.join('\n')).toContain('could not be parsed completely');
    // The response is undetermined now, which is neither a pass nor a proven break.
    expect(evidence(result, ONE).status).toBe('unknown');
  });

  it('says which files were left out of a snapshot, also in the impact that risk is based on', () => {
    const truncated = {
      head: { reason: 'file limit of 3000 reached (7 skipped)', skippedFiles: 7 },
    };
    const { result } = openPullRequest(
      edit(apiFiles, SERVICE, ["plan === 'pro' ?", "plan?.trim() === 'pro' ?"]),
      { truncated },
    );
    expect(result.limitations).toEqual([
      `${API}: 7 files of this repository were not loaded: file limit of 3000 reached (7 skipped)`,
    ]);
    expect(result.impact.limitations).toEqual(result.limitations);
    const overview = evidence(result, `impact:${API}`);
    expect(outcome(overview)).toBe('unknown/low/optional');
    expect(overview.details.partlyLoaded).toEqual([API]);
  });

  it('does not report an endpoint as removed when a size limit dropped its file', () => {
    const limit = { reason: 'file limit of 10 reached (1 skipped)', skippedFiles: 1 };
    // The added file pushes the router out of the snapshot; nobody deleted it.
    const pr = openPullRequest(
      { 'src/lib/added.ts': 'export const added = 1;\n', [ROUTES]: null },
      { truncated: { base: limit, head: limit }, reportedChanges: ['src/lib/added.ts'] },
    );
    const found = evidence(pr.result, ONE);
    expect(outcome(found)).toBe('unknown/high/required');
    expect(found.title).toContain('may have been removed');
    expect(assess(pr).decision).toBe('INCOMPLETE');
  });

  it('mentions a changed file that has no place in the dependency map', () => {
    const { result } = openPullRequest(
      edit(apiFiles, 'package.json', ['"version": "1.4.0"', '"version": "1.5.0"']),
    );
    const overview = evidence(result, `impact:${API}`);
    expect(outcome(overview)).toBe('unknown/low/optional');
    expect(overview.details.untracedFiles).toEqual(['package.json']);
    expect(result.plan.checks.map((c) => c.runnerKind)).toContain('typecheck');
  });
});
