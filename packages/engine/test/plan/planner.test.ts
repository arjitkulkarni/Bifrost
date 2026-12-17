import { nodeId, type BifrostRepoConfigInput, type DependencyGraph } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { planValidation, type PlanInput } from '../../src/plan/planner';
import type { RepoModel } from '../../src/types';
import {
  API,
  change,
  componentNode,
  config,
  deepFreeze,
  evidence,
  graph,
  impact,
  migration,
  moduleInfo,
  moduleNode,
  node,
  op,
  repo,
  WEB,
} from '../checks/builders';

const SERVICE = 'src/services/userService.ts';
const ROUTES = 'src/routes/users.ts';
const API_COMPONENT = nodeId.component(API, 'api');
const WEB_COMPONENT = nodeId.component(WEB, 'web');
const ENDPOINT = nodeId.endpoint(API, 'GET', '/api/users/:param');

const ALL_COMMANDS: BifrostRepoConfigInput['checks'] = {
  typecheck: { command: 'npm run typecheck' },
  test: { command: 'npm test', timeoutSeconds: 120 },
  build: { command: 'npm run build', required: false },
  integration: { command: 'npm run test:integration' },
  migrateUp: { command: 'npm run migrate:up', timeoutSeconds: 60 },
  migrateDown: { command: 'npm run migrate:down', timeoutSeconds: 30 },
};

const apiRepo = (
  settings: Partial<BifrostRepoConfigInput> = {},
  overrides: Partial<RepoModel> = {},
) => repo({ config: config({ checks: ALL_COMMANDS, ...settings }), ...overrides });

const webRepo = () =>
  repo({
    repoKey: WEB,
    config: config({
      components: [{ id: 'web', name: 'Customer Web', kind: 'frontend', paths: ['src/**'] }],
      checks: { typecheck: { command: 'npm run typecheck' }, test: { command: 'npm test' } },
    }),
  });

const endpointNode = node(ENDPOINT, 'endpoint', { repoKey: API, componentId: API_COMPONENT });

const baseGraph = (
  extraEdges: Array<[string, 'imports' | 'validates', string]> = [],
): DependencyGraph =>
  graph(
    [
      componentNode(API, 'api', 'Customer API'),
      componentNode(WEB, 'web', 'Customer Web'),
      moduleNode(API, SERVICE, 'api'),
      moduleNode(API, ROUTES, 'api'),
      endpointNode,
      moduleNode(WEB, 'src/api/users.ts', 'web'),
    ],
    [
      [nodeId.module(API, ROUTES), 'imports', nodeId.module(API, SERVICE)],
      [nodeId.module(WEB, 'src/api/users.ts'), 'consumes', ENDPOINT],
      ...extraEdges,
    ],
  );

/** A change in the API's user service, affecting its routes and endpoint. */
const serviceImpact = (extra: { impacted?: string[]; components?: string[] } = {}) =>
  impact({
    changed: [nodeId.module(API, SERVICE)],
    impacted: [nodeId.module(API, ROUTES), ENDPOINT, ...(extra.impacted ?? [])],
    components: [API_COMPONENT, ...(extra.components ?? [])],
  });

const plan = (input: Partial<PlanInput> = {}) =>
  planValidation({
    head: [apiRepo()],
    changes: [change(SERVICE)],
    impact: serviceImpact(),
    graph: baseGraph(),
    prRepoKey: API,
    previewConfigured: false,
    staticEvidence: [],
    ...input,
  });

const testFile = (file: string, importedFiles: string[] = []) => ({
  repoKey: API,
  file,
  importedFiles,
});

const kindsOf = (result: ReturnType<typeof plan>) =>
  result.checks.map((c) => c.runnerKind ?? c.executor);

describe('runner checks', () => {
  it('plans every declared check once, with settings taken from the config', () => {
    const { checks } = plan();
    expect(
      checks.map((c) => [c.checkId, c.category, c.required, c.command, c.timeoutSeconds]),
    ).toEqual([
      [`runner:${API}:typecheck`, 'typecheck', true, 'npm run typecheck', 600],
      [`runner:${API}:unit_tests`, 'tests', true, 'npm test', 120],
      [`runner:${API}:integration_tests`, 'integration', true, 'npm run test:integration', 600],
      [`runner:${API}:build`, 'build', false, 'npm run build', 600],
    ]);
    for (const check of checks) {
      expect(check).toMatchObject({ executor: 'runner', repoKey: API });
      expect(check.reason).toMatch(/^Customer API is affected by this change\. \S/);
      // No test of this repository reaches the change, so passing tests say nothing about it.
      const target = check.runnerKind === 'unit_tests' ? nodeId.repository(API) : API_COMPONENT;
      expect(check.targetNodeIds).toEqual([target]);
    }
  });

  it('merges several affected components into one check per kind', () => {
    const components: BifrostRepoConfigInput['components'] = [
      { id: 'api', name: 'Customer API', kind: 'backend', paths: ['src/**'] },
      { id: 'worker', name: 'Worker', kind: 'service', paths: ['worker/**'] },
    ];
    const worker = nodeId.component(API, 'worker');
    const result = plan({
      head: [apiRepo({ components })],
      impact: serviceImpact({ components: [worker] }),
    });
    expect(new Set(result.checks.map((c) => c.checkId)).size).toBe(result.checks.length);
    expect(result.checks[0]!.targetNodeIds).toEqual([API_COMPONENT, worker]);
    expect(result.checks[0]!.reason).toContain('Customer API and Worker are affected');
  });

  it('notes the commands the config does not declare instead of inventing them', () => {
    const result = plan({
      head: [apiRepo({ checks: { typecheck: { command: 'tsc' } } })],
    });
    expect(kindsOf(result)).toEqual(['typecheck']);
    expect(result.notes.join(' ')).toContain(
      'declares no command for unit tests, integration tests and a build',
    );
    expect(result.notes.join(' ')).not.toContain('migration');
  });

  it('plans nothing without a readable config, and lists everything as unvalidated', () => {
    const result = plan({ head: [repo({ config: null })] });
    expect(result.checks).toEqual([]);
    expect(result.notes[0]).toContain('no readable bifrost.config.json');
    expect(result.unvalidatedNodeIds).toEqual(
      [API_COMPONENT, ENDPOINT, nodeId.module(API, ROUTES), nodeId.module(API, SERVICE)].sort(),
    );
  });

  it('plans nothing when only documentation changes', () => {
    const result = plan({
      impact: impact({}),
      changes: [change('README.md'), change('docs/LICENSE')],
    });
    expect(result.checks).toEqual([]);
    expect(result.unvalidatedNodeIds).toEqual([]);
    expect(result.notes).toEqual([
      `No code in ${API} is affected by this change, so no checks are planned.`,
    ]);
  });

  it('checks the repository when a changed file belongs to no component', () => {
    const result = plan({
      impact: impact({}),
      changes: [change('package.json'), change('requirements.txt')],
    });
    expect(kindsOf(result)).toContain('typecheck');
    expect(result.checks[0]).toMatchObject({ targetNodeIds: [nodeId.repository(API)] });
    expect(result.checks[0]!.reason).toContain('2 changed files belong to no declared component');
  });

  it('counts a changed file without a graph node towards the component that owns it', () => {
    const result = plan({ impact: impact({}), changes: [change('src/template.html')] });
    expect(result.checks[0]!.targetNodeIds).toEqual([API_COMPONENT]);
  });

  it('counts a pass for nothing when the command cannot fail', () => {
    const checks = {
      typecheck: { command: 'echo "no types"' },
      build: { command: 'npm run build' },
    };
    const { checks: planned, notes } = plan({ head: [apiRepo({ checks })] });
    expect(planned.map((c) => [c.runnerKind, c.targetNodeIds])).toEqual([
      ['typecheck', [nodeId.repository(API)]],
      ['build', [API_COMPONENT]],
    ]);
    expect(notes).toContainEqual(
      expect.stringMatching(/^Type check in .* runs "echo "no types"", .* proves nothing/),
    );
    const onlyIdle = plan({ head: [apiRepo({ checks: { typecheck: checks.typecheck } })] });
    const nothing = plan({ head: [apiRepo({ checks: {} })] });
    expect(onlyIdle.unvalidatedNodeIds).toEqual(nothing.unvalidatedNodeIds);
    expect(onlyIdle.unvalidatedNodeIds).toContain(API_COMPONENT);
  });

  it('points out that the PR changes its own check configuration', () => {
    const result = plan({ changes: [change(SERVICE), change('bifrost.config.json')] });
    expect(result.notes.join(' ')).toContain('This pull request edits bifrost.config.json');
    expect(plan().notes.join(' ')).not.toContain('This pull request edits');
  });
});

describe('impact-based test selection', () => {
  const unitFiles = (input: Partial<PlanInput>) =>
    plan(input).checks.find((c) => c.runnerKind === 'unit_tests')!;

  it('selects tests that import affected code and leaves out the others', () => {
    const tests = [
      testFile('tests/routes.test.ts', [ROUTES]),
      testFile('tests/health.test.ts', ['src/health.ts']),
      testFile('tests/service.test.ts', [SERVICE]),
    ];
    const check = unitFiles({ head: [apiRepo({}, { tests })] });
    expect(check.testFiles).toEqual(['tests/routes.test.ts', 'tests/service.test.ts']);
    expect(check.reason).toContain('2 of 3 test files reach the affected code');
  });

  it('follows imports transitively through the graph, across modules the impact does not list', () => {
    const m = (file: string) => nodeId.module(API, file);
    const tests = [testFile('tests/deep.test.ts', ['src/a.ts'])];
    const check = unitFiles({
      head: [apiRepo({}, { tests })],
      graph: baseGraph([
        [m('src/a.ts'), 'imports', m('src/b.ts')],
        [m('src/b.ts'), 'imports', m('src/a.ts')],
        [m('src/b.ts'), 'imports', m(SERVICE)],
      ]),
    });
    expect(check.testFiles).toEqual(['tests/deep.test.ts']);
  });

  it('uses validates edges of test suites', () => {
    const check = unitFiles({
      head: [apiRepo({}, { tests: [testFile('tests/x.test.ts')] })],
      graph: baseGraph([
        [nodeId.testSuite(API, 'tests/x.test.ts'), 'validates', nodeId.module(API, ROUTES)],
      ]),
    });
    expect(check.testFiles).toEqual(['tests/x.test.ts']);
  });

  it('does not select a test only because it consumes an affected endpoint', () => {
    const m = nodeId.module(API, 'tests/x.test.ts');
    const base = baseGraph();
    const consumes = graph([], [[m, 'consumes', ENDPOINT]]).edges;
    const check = unitFiles({
      head: [apiRepo({}, { tests: [testFile('tests/x.test.ts')] })],
      graph: { ...base, edges: [...base.edges, ...consumes] },
    });
    expect(check.testFiles).toBeUndefined();
  });

  it('selects a test that the PR changes', () => {
    const file = 'tests/new.test.ts';
    const check = unitFiles({
      head: [apiRepo({}, { modules: [moduleInfo(file, { isTest: true })] })],
      impact: impact({ changed: [nodeId.module(API, file)], components: [API_COMPONENT] }),
    });
    expect(check.testFiles).toEqual([file]);
  });

  it('omits the list and says so when no test reaches the affected code', () => {
    const result = plan({ head: [apiRepo({}, { tests: [testFile('tests/health.test.ts')] })] });
    const check = result.checks.find((c) => c.runnerKind === 'unit_tests')!;
    expect(check).not.toHaveProperty('testFiles');
    expect(check.reason).toContain(
      'The only test file does not reach the affected code, so a pass says little about this change',
    );
    expect(result.notes.join(' ')).toContain('No unit test file in acme/customer-api reaches');
  });

  it('notes that a passing command proves nothing when there are no test files', () => {
    expect(plan().notes.join(' ')).toContain('No test files were found');
  });

  it('keeps integration tests out of the unit test command only if they have their own', () => {
    const tests = [
      testFile('tests/integration/users.test.ts', [ROUTES]),
      testFile('tests/users.e2e.test.ts', [ROUTES]),
      testFile('tests/integrationsPage.test.ts', [ROUTES]),
    ];
    const split = plan({ head: [apiRepo({}, { tests })] }).checks;
    expect(split.find((c) => c.runnerKind === 'unit_tests')!.testFiles).toEqual([
      'tests/integrationsPage.test.ts',
    ]);
    expect(split.find((c) => c.runnerKind === 'integration_tests')!.testFiles).toEqual([
      'tests/integration/users.test.ts',
      'tests/users.e2e.test.ts',
    ]);
    const single = unitFiles({
      head: [apiRepo({ checks: { test: { command: 'npm test' } } }, { tests })],
    });
    expect(single.testFiles).toHaveLength(3);
  });
});

describe('migration check', () => {
  const file = 'migrations/002-rename.js';
  const migrations = [
    migration(file, [op('renameField', { field: 'name', to: 'fullName' })]),
    migration('migrations/001-init.js', [op('createIndex', { collection: 'orders' })]),
  ];
  const migrationPlan = (checks: BifrostRepoConfigInput['checks'], path = file) =>
    plan({ head: [apiRepo({ checks }, { migrations })], changes: [change(path, 'added')] });

  it('is planned only when a migration changes', () => {
    expect(kindsOf(plan({ head: [apiRepo({}, { migrations })] }))).not.toContain(
      'migration_up_down',
    );
    const result = migrationPlan(ALL_COMMANDS);
    const check = result.checks.find((c) => c.runnerKind === 'migration_up_down')!;
    expect(check).toMatchObject({
      checkId: `runner:${API}:migration_up_down`,
      category: 'database_migration',
      command: 'npm run migrate:up',
      downCommand: 'npm run migrate:down',
      required: true,
      targetNodeIds: [nodeId.collection('users'), nodeId.migration(API, file)],
    });
    expect(check.reason).toContain(file);
    expect(check.reason).toContain('npm run migrate:down');
    for (const other of result.checks)
      if (other !== check) expect(other.downCommand).toBeUndefined();
  });

  it('allows enough time for up, down and up again', () => {
    const check = migrationPlan({
      migrateUp: { command: 'up', timeoutSeconds: 60 },
      migrateDown: { command: 'down', timeoutSeconds: 30 },
    }).checks[0];
    expect(check).toMatchObject({ timeoutSeconds: 150 });
  });

  it('validates the collections the migration touches, not every affected collection', () => {
    const collections = [nodeId.collection('orders'), nodeId.collection('users')];
    const result = plan({
      head: [apiRepo({ checks: { migrateUp: { command: 'up' } } }, { migrations })],
      changes: [change(file, 'added')],
      impact: impact({ changed: [nodeId.migration(API, file)], impacted: collections }),
    });
    expect(result.unvalidatedNodeIds).toEqual([nodeId.collection('orders')]);
  });

  it('is planned when only a rollback script changes', () => {
    expect(kindsOf(migrationPlan(ALL_COMMANDS, 'migrations/001.down.sql'))).toContain(
      'migration_up_down',
    );
  });

  it('counts the timeout once when one command runs both directions', () => {
    const dryRun = { command: 'npm run migrate:check', timeoutSeconds: 60 };
    const result = migrationPlan({ migrateUp: dryRun, migrateDown: dryRun });
    expect(result.checks[0]).toMatchObject({
      command: dryRun.command,
      downCommand: dryRun.command,
      timeoutSeconds: 60,
    });
    // The runner ignores space around a command when it compares the two.
    const padded = { ...dryRun, command: ` ${dryRun.command} ` };
    expect(migrationPlan({ migrateUp: dryRun, migrateDown: padded }).checks[0]).toMatchObject({
      timeoutSeconds: 60,
    });
  });

  it('notes what is not tested when a command is missing', () => {
    const upOnly = migrationPlan({ migrateUp: { command: 'up' } });
    expect(kindsOf(upOnly)).toEqual(['migration_up_down']);
    expect(upOnly.checks[0]).not.toHaveProperty('downCommand');
    expect(upOnly.notes.join(' ')).toContain('no migrateDown command');
    const none = migrationPlan({ migrateDown: { command: 'down' } });
    expect(kindsOf(none)).toEqual([]);
    expect(none.notes.join(' ')).toContain('running migrations');
    expect(none.unvalidatedNodeIds).toEqual(
      plan({ head: [apiRepo({ checks: {} })] }).unvalidatedNodeIds,
    );
  });
});

describe('preview check', () => {
  const routes = [{ path: '/api/users/:id' }, { path: '/health', required: false }];
  const endpoints = [
    {
      repoKey: API,
      method: 'GET' as const,
      path: '/api/users/:param',
      rawPath: '/:id',
      handlerFile: ROUTES,
      location: { repoKey: API, file: ROUTES, line: 1 },
      responseSource: 'unknown' as const,
      responseDependsOn: [],
    },
  ];
  const head = [apiRepo({ preview: { provider: 'vercel', routes } }, { endpoints })];

  it('is planned only when a preview provider is configured', () => {
    const check = plan({ head, previewConfigured: true }).checks.at(-1)!;
    expect(check).toMatchObject({
      checkId: `preview:${API}`,
      category: 'preview',
      executor: 'preview',
      required: true,
      targetNodeIds: [API_COMPONENT, ENDPOINT],
    });
    expect(check).not.toHaveProperty('runnerKind');
    const without = plan({ head, previewConfigured: false });
    expect(kindsOf(without)).not.toContain('preview');
    expect(without.notes.join(' ')).toContain('no preview provider is connected');
  });

  it('names the declared routes with everything that is expected of them', () => {
    const declared = [
      { path: '/api/users/1', expectJsonKeys: ['user.email'] },
      { path: '/health', method: 'HEAD' as const, expectStatus: 204, required: false },
    ];
    const settings = config({ preview: { provider: 'vercel', routes: declared } });
    const result = plan({ head: [repo({ config: settings })], previewConfigured: true });
    const check = result.checks.find((c) => c.executor === 'preview')!;
    expect(check.previewRoutes).toEqual([
      {
        path: '/api/users/1',
        method: 'GET',
        expectStatus: 200,
        expectJsonKeys: ['user.email'],
        required: true,
      },
      { path: '/health', method: 'HEAD', expectStatus: 204, expectJsonKeys: [], required: false },
    ]);
    // The plan is stored and changed by others, so it must not share anything with the config.
    check.previewRoutes![0]!.expectJsonKeys.push('changed');
    expect(settings.preview.routes[0]!.expectJsonKeys).toEqual(['user.email']);
    expect(plan().checks.every((c) => !('previewRoutes' in c))).toBe(true);
  });

  it('is optional when all its routes are optional', () => {
    const optional = [apiRepo({ preview: { routes: [{ path: '/', required: false }] } })];
    expect(plan({ head: optional, previewConfigured: true }).checks.at(-1)).toMatchObject({
      executor: 'preview',
      required: false,
    });
  });

  it('is not planned without routes, because an empty check proves nothing', () => {
    const result = plan({ previewConfigured: true });
    expect(kindsOf(result)).not.toContain('preview');
    expect(result.notes.join(' ')).toContain('no preview routes are declared');
  });
});

describe('what a pass counts for, with several components in one repository', () => {
  const JOB = 'worker/job.ts';
  const worker = nodeId.component(API, 'worker');
  const job = nodeId.module(API, JOB);
  const components: BifrostRepoConfigInput['components'] = [
    { id: 'api', name: 'Customer API', kind: 'backend', paths: ['src/**'] },
    { id: 'worker', name: 'Worker', kind: 'service', paths: ['worker/**'] },
  ];
  const planFor = (
    settings: Partial<BifrostRepoConfigInput>,
    overrides: Partial<RepoModel> = {},
    input: Partial<PlanInput> = {},
  ) => {
    const base = baseGraph();
    return plan({
      head: [apiRepo({ components, ...settings }, overrides)],
      changes: [change(SERVICE), change(JOB)],
      impact: serviceImpact({ impacted: [job], components: [worker] }),
      graph: {
        nodes: [
          ...base.nodes,
          componentNode(API, 'worker', 'Worker'),
          moduleNode(API, JOB, 'worker'),
        ],
        edges: base.edges,
      },
      ...input,
    });
  };
  const find = (result: ReturnType<typeof plan>, id: string) =>
    result.checks.find((c) => c.checkId === id)!;

  it('counts unit tests only for the components whose affected code they reach', () => {
    const result = planFor(
      { checks: { test: { command: 'npm test' } } },
      { tests: [testFile('tests/users.test.ts', [SERVICE])] },
    );
    const check = find(result, `runner:${API}:unit_tests`);
    expect(check.targetNodeIds).toEqual([API_COMPONENT]);
    expect(check.reason).toContain('No test reaches the affected code of Worker.');
    expect(result.unvalidatedNodeIds).toEqual([worker, job]);
  });

  it('counts a smoke test only for the components that answer its requests', () => {
    const endpoints = [
      {
        repoKey: API,
        method: 'GET' as const,
        path: '/api/users/:param',
        rawPath: '/:id',
        handlerFile: ROUTES,
        location: { repoKey: API, file: ROUTES, line: 1 },
        responseSource: 'unknown' as const,
        responseDependsOn: [],
      },
    ];
    const targets = (path: string, settings: Partial<BifrostRepoConfigInput> = {}) =>
      find(
        planFor(
          { preview: { provider: 'vercel', routes: [{ path }] }, ...settings },
          { endpoints },
          { previewConfigured: true },
        ),
        `preview:${API}`,
      ).targetNodeIds;
    expect(targets('/api/users/1')).toEqual([API_COMPONENT, ENDPOINT]);
    // Nobody knows who answers it, so a pass must not count for anyone.
    expect(targets('/unknown')).toEqual([nodeId.repository(API)]);
    const withPages = components.map((c) => ({
      ...c,
      kind: c.id === 'worker' ? ('frontend' as const) : c.kind,
    }));
    expect(targets('/', { components: withPages })).toEqual([worker]);
  });
});

describe('other affected repositories', () => {
  const crossRepo = {
    head: [apiRepo(), webRepo()],
    impact: serviceImpact({
      impacted: [nodeId.module(WEB, 'src/api/users.ts')],
      components: [WEB_COMPONENT],
    }),
  };

  it('are noted but never planned, because their unchanged code proves nothing', () => {
    const result = plan(crossRepo);
    expect(result.checks.every((c) => c.repoKey === API)).toBe(true);
    const note = result.notes.find((n) => n.startsWith(WEB))!;
    expect(note).toContain('(Customer Web)');
    expect(note).toContain('without this change');
    expect(note).toContain('No other check covers it.');
    expect(result.unvalidatedNodeIds).toEqual([
      WEB_COMPONENT,
      nodeId.module(WEB, 'src/api/users.ts'),
    ]);
  });

  it('are validated by static evidence that ran, whatever its result', () => {
    for (const status of ['passed', 'failed', 'warning'] as const) {
      const result = plan({
        ...crossRepo,
        staticEvidence: [
          evidence({ status, relatedNodeIds: [nodeId.module(WEB, 'src/api/users.ts')] }),
        ],
      });
      expect(result.unvalidatedNodeIds).toEqual([]);
      expect(result.notes.join(' ')).toContain('1 static check result covers it instead.');
    }
  });

  it('keep a hint at the parts that a static check did not look at', () => {
    const page = nodeId.module(WEB, 'src/page.ts');
    const result = plan({
      ...crossRepo,
      impact: serviceImpact({
        impacted: [nodeId.module(WEB, 'src/api/users.ts'), page],
        components: [WEB_COMPONENT],
      }),
      staticEvidence: [evidence({ relatedNodeIds: [nodeId.module(WEB, 'src/api/users.ts')] })],
    });
    expect(result.unvalidatedNodeIds).toContain(page);
    expect(result.notes.join(' ')).toContain(
      '1 static check result covers all but 1 affected part of it instead.',
    );
  });

  it('stay unvalidated when the static check could not decide', () => {
    for (const status of ['unknown', 'not_run', 'skipped'] as const) {
      const result = plan({
        ...crossRepo,
        staticEvidence: [
          evidence({ status, relatedNodeIds: [nodeId.module(WEB, 'src/api/users.ts')] }),
        ],
      });
      expect(result.unvalidatedNodeIds).toContain(WEB_COMPONENT);
    }
  });
});

describe('unvalidated nodes', () => {
  it('lists endpoints that only type checking could see', () => {
    const typecheckOnly = [apiRepo({ checks: { typecheck: { command: 'tsc' } } })];
    expect(plan({ head: typecheckOnly }).unvalidatedNodeIds).toEqual([ENDPOINT]);
  });

  it('does not count unit tests that never reach the affected code', () => {
    const head = (importedFiles: string[]) => [
      apiRepo(
        { checks: { test: { command: 'npm test' } } },
        { tests: [testFile('tests/a.test.ts', importedFiles)] },
      ),
    ];
    expect(plan({ head: head([SERVICE]) }).unvalidatedNodeIds).toEqual([]);
    expect(plan({ head: head([]) }).unvalidatedNodeIds).toEqual([
      API_COMPONENT,
      ENDPOINT,
      nodeId.module(API, ROUTES),
      nodeId.module(API, SERVICE),
    ]);
  });

  it('leaves out tests that were only selected, but not a test the change edits', () => {
    const selected = nodeId.testSuite(WEB, 'tests/users.test.ts');
    const edited = nodeId.testSuite(API, 'tests/users.test.ts');
    const result = plan({
      head: [apiRepo({ checks: { build: { command: 'npm run build' } } })],
      impact: impact({
        changed: [nodeId.module(API, SERVICE), edited],
        impacted: [selected],
        components: [API_COMPONENT],
      }),
    });
    expect(result.unvalidatedNodeIds).toEqual([edited]);
  });

  it('lists variables and collections unless a check speaks about them', () => {
    const variable = nodeId.envVar(API, 'KEY');
    const collection = nodeId.collection('users');
    const input = {
      head: [apiRepo({ checks: { typecheck: { command: 'tsc' } } })],
      impact: impact({
        changed: [variable, collection, nodeId.repository(API)],
        components: [API_COMPONENT],
      }),
    };
    expect(plan(input).unvalidatedNodeIds).toEqual([collection, variable]);
    const staticEvidence = [
      evidence({ category: 'environment', relatedNodeIds: [variable] }),
      evidence({ category: 'impact', relatedNodeIds: [collection] }),
    ];
    expect(plan({ ...input, staticEvidence }).unvalidatedNodeIds).toEqual([collection]);
  });

  it('does not let a declared variable vouch for the component that owns it', () => {
    const variable = nodeId.envVar(API, 'KEY');
    const base = baseGraph();
    const result = plan({
      head: [apiRepo({ checks: {} })],
      graph: {
        ...base,
        nodes: [
          ...base.nodes,
          node(variable, 'envVar', { repoKey: API, componentId: API_COMPONENT }),
        ],
      },
      staticEvidence: [evidence({ category: 'environment', relatedNodeIds: [variable] })],
    });
    expect(result.unvalidatedNodeIds).toContain(API_COMPONENT);
  });

  it('resolves removed files and endpoints that are gone from the head graph', () => {
    const removed = nodeId.module(API, 'src/old.ts');
    const gone = nodeId.endpoint(API, 'DELETE', '/api/users/:param');
    const result = plan({
      head: [apiRepo({ checks: { typecheck: { command: 'tsc' } } })],
      impact: impact({ changed: [removed, gone], components: [API_COMPONENT] }),
      changes: [change('src/old.ts', 'removed')],
    });
    expect(result.unvalidatedNodeIds).toEqual([gone]);
  });

  it('counts a test of a removed file, which only the impact path still connects to it', () => {
    const removed = nodeId.module(API, 'src/old.ts');
    const suite = nodeId.testSuite(API, 'tests/old.test.ts');
    const analysis = impact({ changed: [removed], components: [API_COMPONENT] });
    analysis.impacted.push({
      nodeId: suite,
      distance: 1,
      path: [removed, suite],
      via: ['validates'],
      confidence: 'static',
    });
    const result = plan({
      head: [
        apiRepo(
          { checks: { test: { command: 'npm test' } } },
          { tests: [testFile('tests/old.test.ts')] },
        ),
      ],
      impact: analysis,
      changes: [change('src/old.ts', 'removed')],
    });
    expect(result.checks[0]).toMatchObject({
      testFiles: ['tests/old.test.ts'],
      targetNodeIds: [API_COMPONENT],
    });
    expect(result.checks[0]!.reason).not.toContain('No test reaches');
    expect(result.unvalidatedNodeIds).toEqual([]);
  });
});

describe('robustness', () => {
  it('is deterministic, order-independent and does not mutate its input', () => {
    const tests = [testFile('tests/b.test.ts', [SERVICE]), testFile('tests/a.test.ts', [ROUTES])];
    const build = (reverse: boolean): PlanInput => {
      const flip = <T>(items: T[]) => (reverse ? [...items].reverse() : items);
      const g = baseGraph();
      const analysis = serviceImpact({
        impacted: [nodeId.module(WEB, 'src/api/users.ts')],
        components: [WEB_COMPONENT],
      });
      return deepFreeze({
        head: flip([apiRepo({}, { tests: flip(tests) }), webRepo()]),
        changes: flip([change(SERVICE), change('package.json')]),
        impact: {
          ...analysis,
          impacted: flip(analysis.impacted),
          affectedComponents: flip(analysis.affectedComponents),
        },
        graph: { nodes: flip(g.nodes), edges: flip(g.edges) },
        prRepoKey: API,
        previewConfigured: true,
        staticEvidence: [],
      });
    };
    expect(planValidation(build(true))).toEqual(planValidation(build(false)));
  });

  it('handles an unknown repository, an empty graph and hostile ids', () => {
    const result = plan({
      head: [],
      graph: graph([]),
      impact: impact({ changed: ['__proto__', 'constructor:x', ''], components: ['component:'] }),
    });
    expect(result.checks).toEqual([]);
    expect(result.unvalidatedNodeIds).toContain('__proto__');
  });

  it('does not mix up repositories whose keys share a prefix', () => {
    const other = 'acme/customer-api-v2';
    const result = plan({
      head: [apiRepo(), repo({ repoKey: other })],
      impact: serviceImpact({ impacted: [nodeId.module(other, 'src/x.ts')] }),
      graph: graph([]),
    });
    expect(result.notes.some((n) => n.startsWith(`${other} is affected`))).toBe(true);
    expect(result.unvalidatedNodeIds).toContain(nodeId.module(other, 'src/x.ts'));

    // Not connected at all: still not the same repository.
    const unknownRepo = plan({
      impact: serviceImpact({ impacted: [nodeId.module(other, 'src/x.ts')] }),
      graph: graph([]),
    });
    expect(unknownRepo.unvalidatedNodeIds).toContain(nodeId.module(other, 'src/x.ts'));
  });

  it('plans a large cyclic graph quickly', () => {
    const size = 5_000;
    const id = (i: number) => nodeId.module(API, `src/m${i % size}.ts`);
    const edges = Array.from({ length: size * 4 }, (_, i): [string, 'imports', string] => [
      id(i),
      'imports',
      id(i * 7 + 1),
    ]);
    const large = graph(
      Array.from({ length: size }, (_, i) => moduleNode(API, `src/m${i}.ts`, 'api')),
      edges,
    );
    const tests = Array.from({ length: 1_000 }, (_, i) =>
      testFile(`tests/t${i}.test.ts`, [`src/m${i}.ts`]),
    );
    const everything = Array.from({ length: size }, (_, i) => id(i));
    const started = performance.now();
    const result = plan({
      head: [apiRepo({}, { tests })],
      graph: large,
      impact: impact({ changed: [id(0)], impacted: everything, components: [API_COMPONENT] }),
    });
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(result.checks.find((c) => c.runnerKind === 'unit_tests')!.testFiles).toHaveLength(1_000);
  });
});
