import {
  evidenceDraftSchema,
  nodeId,
  type BifrostRepoConfigInput,
  type EvidenceDraft,
  type SecurityEvidenceDetails,
} from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { checkManifestPolicy, type ManifestVersion } from '../../src/checks/manifestPolicy';
import { API, BASE_SHA, config, deepFreeze, HEAD_SHA, repo } from './builders';
import { githubToken, stripeKey } from './credentials';

type Manifest = Required<
  Pick<BifrostRepoConfigInput, 'components' | 'checks' | 'env' | 'preview'>
> &
  BifrostRepoConfigInput;

/** The manifest of a small shop, as a person would write it. */
const manifest = (): Manifest => ({
  components: [
    { id: 'web', name: 'Web', kind: 'frontend', criticality: 'high', paths: ['apps/web/**'] },
    {
      id: 'api',
      name: 'API',
      kind: 'backend',
      criticality: 'critical',
      paths: ['apps/api/**', 'packages/db/**'],
    },
  ],
  env: {
    required: ['MONGODB_URI', 'JWT_SECRET'],
    optional: ['PORT'],
    environments: { production: ['MONGODB_URI', 'JWT_SECRET'], preview: ['MONGODB_URI'] },
  },
  checks: {
    typecheck: { command: 'npm run typecheck' },
    test: { command: 'npm test' },
    build: { command: 'npm run build', required: false },
  },
  preview: {
    provider: 'vercel',
    routes: [
      { path: '/health' },
      { path: '/api/users/1', expectJsonKeys: ['user.email', 'user.name'] },
    ],
  },
});

function check(base: ManifestVersion, head: ManifestVersion): EvidenceDraft | null {
  const input = deepFreeze({ repoKey: API, base, head, baseSha: BASE_SHA, headSha: HEAD_SHA });
  const evidence = checkManifestPolicy(input);
  if (evidence) expect(evidenceDraftSchema.parse(evidence)).toEqual(evidence);
  return evidence;
}

/** The evidence after an edit of the manifest above. */
function afterEdit(edit: (manifest: Manifest) => void): EvidenceDraft | null {
  const head = manifest();
  edit(head);
  return check(config(manifest()), config(head));
}

const messages = (evidence: EvidenceDraft | null): string[] =>
  ((evidence?.details as unknown as SecurityEvidenceDetails | undefined)?.findings ?? []).map(
    (f) => `${f.rule} | ${f.message}`,
  );

describe('checkManifestPolicy', () => {
  it('warns about a weaker rule and says what it was', () => {
    const evidence = afterEdit((m) => delete m.checks.typecheck);
    expect(evidence).toEqual({
      key: 'manifest:acme/customer-api',
      category: 'security',
      checkName: 'Repository rules',
      status: 'warning',
      severity: 'high',
      required: false,
      executor: 'static',
      title: 'bifrost.config.json: checks.typecheck was removed',
      summary:
        'checks.typecheck was removed. It ran "npm run typecheck" and was required. ' +
        'This pull request is already checked with the new rules. Approve it only if the change is intended, ' +
        'for example because the code behind a rule is gone as well.',
      source: {
        repoKey: API,
        file: 'bifrost.config.json',
        baseSha: BASE_SHA,
        headSha: HEAD_SHA,
      },
      details: {
        scannedFiles: 1,
        findings: [
          {
            file: 'bifrost.config.json',
            line: 1,
            rule: 'check-removed:typecheck',
            message: 'checks.typecheck was removed. It ran "npm run typecheck" and was required.',
          },
        ],
      },
      relatedNodeIds: [nodeId.repository(API)],
      reproduce: {
        description: 'Compare bifrost.config.json at commit base000 with commit head111.',
      },
    });
  });

  it('puts several changes into one evidence', () => {
    const evidence = afterEdit((m) => {
      delete m.checks.test;
      m.components.pop();
      m.preview.routes = [];
      m.env.required = [];
    });
    expect(evidence?.title).toBe('6 rules in bifrost.config.json became weaker');
    expect(evidence?.summary).toMatch(
      /^checks\.test was removed; component api was removed; preview route GET \/health was removed; .*; and 1 more\. This pull request/,
    );
    expect(messages(evidence)).toHaveLength(6);
  });

  it.each<[string, (m: Manifest) => void]>([
    ['nothing changed', () => {}],
    ['a check was added', (m) => (m.checks.integration = { command: 'npm run e2e' })],
    ['a check became required', (m) => (m.checks.build = { command: 'npm run build' })],
    ['a command was replaced by a real one', (m) => (m.checks.test = { command: 'npx vitest' })],
    [
      'a component was added',
      (m) => m.components.push({ ...m.components[0]!, id: 'x', paths: ['x/**'] }),
    ],
    ['a criticality was raised', (m) => (m.components[0]!.criticality = 'critical')],
    ['a component was renamed', (m) => (m.components[1]!.id = 'backend')],
    ['the components were reordered', (m) => m.components.reverse()],
    ['a route was added', (m) => m.preview.routes!.push({ path: '/status' })],
    ['a route wants a login now', (m) => (m.preview.routes![1]!.expectStatus = 401)],
    [
      'a JSON key was renamed',
      (m) => (m.preview.routes![1]!.expectJsonKeys = ['user.email', 'user.fullName']),
    ],
    ['the routes were reordered', (m) => m.preview.routes!.reverse()],
    ['a variable became required', (m) => m.env.required!.push('PORT')],
    [
      'the variables were reordered and spaced',
      (m) => (m.env.required = ['JWT_SECRET', ' MONGODB_URI ']),
    ],
    [
      'an environment was renamed',
      (m) =>
        (m.env.environments = { prod: ['JWT_SECRET', 'MONGODB_URI'], preview: ['MONGODB_URI'] }),
    ],
    [
      'a test folder was added',
      (m) => (m.tests = { patterns: ['**/*.test.ts', 'tests/**/*.ts', 'qa/**'] }),
    ],
  ])('has nothing to say when %s', (_, edit) => {
    expect(messages(afterEdit(edit))).toEqual([]);
    expect(afterEdit(edit)).toBeNull();
  });
});

describe('weaker checks', () => {
  it.each<[string, (m: Manifest) => void, string]>([
    [
      'an optional check is removed',
      (m) => delete m.checks.build,
      'check-removed:build | checks.build was removed. It ran "npm run build" and was optional.',
    ],
    [
      'a check is no longer required',
      (m) => (m.checks.test = { command: 'npm test', required: false }),
      'check-optional:test | checks.test.required changed from true to false. It runs "npm test".',
    ],
    [
      'the result of a command is ignored',
      (m) => (m.checks.test = { command: 'npm test || true' }),
      'check-cannot-fail:test | checks.test can no longer fail. Its command changed from "npm test" to "npm test || true", which is written to succeed in any case.',
    ],
    [
      'a command is replaced by one that does nothing',
      (m) => (m.checks.typecheck = { command: 'echo "skipped"' }),
      'check-cannot-fail:typecheck | checks.typecheck can no longer fail. Its command changed from "npm run typecheck" to "echo "skipped"", which is written to succeed in any case.',
    ],
  ])('are reported when %s', (_, edit, message) => {
    expect(messages(afterEdit(edit))).toEqual([message]);
  });

  it('reports both when a check is optional and cannot fail', () => {
    const evidence = afterEdit((m) => (m.checks.test = { command: 'true', required: false }));
    expect(messages(evidence).map((m) => m.split(' ')[0])).toEqual([
      'check-optional:test',
      'check-cannot-fail:test',
    ]);
  });

  it('does not repeat what was wrong before', () => {
    const before = manifest();
    before.checks.test = { command: 'npm test || true' };
    const after = manifest();
    after.checks.test = { command: 'echo ok' };
    expect(check(config(before), config(after))).toBeNull();
  });
});

describe('weaker preview rules', () => {
  it.each<[string, (m: Manifest) => void, string]>([
    [
      'a route is removed',
      (m) => m.preview.routes!.shift(),
      'preview-route-removed:GET /health | Preview route GET /health was removed. It had to answer with status 200 and was required.',
    ],
    [
      'a route is asked with another method',
      (m) => (m.preview.routes![0]!.method = 'HEAD'),
      'preview-route-removed:GET /health | Preview route GET /health was removed. It had to answer with status 200 and was required.',
    ],
    [
      'a route is optional',
      (m) => (m.preview.routes![0]!.required = false),
      'preview-route-optional:GET /health | Preview route GET /health is no longer required.',
    ],
    [
      'an error is expected',
      (m) => (m.preview.routes![0]!.expectStatus = 503),
      'preview-route-error:GET /health | Preview route GET /health has to answer with status 503 instead of 200. A server error passes the check now.',
    ],
    [
      'fewer keys are expected',
      (m) => (m.preview.routes![1]!.expectJsonKeys = ['user.email']),
      'preview-route-keys:GET /api/users/1 | Preview route GET /api/users/1 no longer has to contain user.name.',
    ],
    [
      'no preview is looked at',
      (m) => (m.preview.provider = 'none'),
      'preview-disabled | preview.provider changed from vercel to none.',
    ],
  ])('are reported when %s', (_, edit, message) => {
    expect(messages(afterEdit(edit))).toEqual([message]);
  });

  it('reads several entries for one route as one rule', () => {
    const split = afterEdit((m) => {
      m.preview.routes!.splice(
        1,
        1,
        { path: '/api/users/1', expectJsonKeys: ['user.email'] },
        { path: '/api/users/1', expectJsonKeys: ['user.name'], required: false },
      );
    });
    expect(split).toBeNull();
  });
});

describe('weaker environment rules', () => {
  it('are reported when a variable is not required any more', () => {
    expect(messages(afterEdit((m) => m.env.required!.pop()))).toEqual([
      'env-not-required:JWT_SECRET | env.required no longer lists JWT_SECRET. An environment without it does not fail the check any more.',
    ]);
    const optional = afterEdit((m) => m.env.optional!.push(m.env.required!.pop()!));
    expect(messages(optional)).toEqual([
      'env-not-required:JWT_SECRET | env.required no longer lists JWT_SECRET. It is listed under env.optional now. An environment without it does not fail the check any more.',
    ]);
    // Only a declared variable is certain to be in the graph.
    expect(optional?.relatedNodeIds).toEqual([
      nodeId.envVar(API, 'JWT_SECRET'),
      nodeId.repository(API),
    ]);
  });

  it('are reported when an environment is not compared any more', () => {
    const evidence = afterEdit((m) => (m.env.environments = { preview: ['MONGODB_URI'] }));
    expect(messages(evidence)).toEqual([
      'environment-removed:production | env.environments no longer lists production. It named 2 variables. Required variables are compared with that environment only if a deployment provider reports its names.',
    ]);
  });
});

describe('code that counts as tests', () => {
  it('is reported, because it is not analysed as product code any more', () => {
    const evidence = afterEdit((m) => (m.tests = { patterns: ['**/*.test.ts', 'apps/**/*.ts'] }));
    expect(messages(evidence)).toEqual([
      'tests-cover-code:apps/**/*.ts | tests.patterns now includes "apps/**/*.ts". It covers files of component web and component api. Files that count as tests are not analysed as product code.',
    ]);
    expect(evidence?.relatedNodeIds).toEqual([
      nodeId.component(API, 'api'),
      nodeId.component(API, 'web'),
      nodeId.repository(API),
    ]);
  });
});

describe('the two versions', () => {
  it('can be manifests or repository models', () => {
    const [before, after] = [config(manifest()), config({ ...manifest(), checks: {} })];
    const expected = check(before, after);
    expect(messages(expected)).toHaveLength(3);
    const models = [before, after].map((c) => repo({ config: c }));
    expect(check(models[0], models[1])).toEqual(expected);
    expect(check(models[0], after)).toEqual(expected);
  });

  it('cannot become weaker without rules before', () => {
    expect(check(null, config())).toBeNull();
    expect(check(undefined, null)).toBeNull();
    expect(check(repo({ config: null }), config())).toBeNull();
  });

  it('are weaker when the new one is missing or cannot be used', () => {
    const text =
      'config-removed | bifrost.config.json was removed or can no longer be read. It declared 3 checks (typecheck, test, build), 2 components (web and api), 2 preview routes and 2 required variables. None of this applies any more.';
    const before = config(manifest());
    const gone = check(before, null);
    expect(messages(gone)).toEqual([text]);
    expect(gone?.title).toBe('bifrost.config.json was removed or can no longer be read');
    expect(messages(check(before, repo({ config: null })))).toEqual([text]);
    // The analysis refuses a pattern that could take minutes, and then it uses nothing of the file.
    const unsafe = config(manifest());
    unsafe.components[0]!.paths = [`+(${'a+(b'.repeat(30)}${')'.repeat(30)})`];
    expect(messages(check(before, unsafe))).toEqual([text]);
  });

  it('give the same answer every time', () => {
    const edit = (m: Manifest) => {
      m.checks = {};
      m.env.required = [];
      m.components = [m.components[0]!];
    };
    expect(afterEdit(edit)).toEqual(afterEdit(edit));
  });
});

describe('text from a manifest', () => {
  it('is shown without credentials', () => {
    const [token, key] = [githubToken(), stripeKey()];
    const before = manifest();
    before.checks.test = { command: `TOKEN=${token} npm test --key ${key}` };
    before.env.required = [token];
    before.preview.routes = [{ path: `/x?key=${key}` }];
    const output = JSON.stringify(check(config(before), config({ ...manifest(), checks: {} })));
    expect(output).toContain(
      'It ran \\"TOKEN=[hidden] npm test --key [hidden]\\" and was required.',
    );
    expect(output).not.toContain(token.slice(4, 16));
    expect(output).not.toContain(key.slice(10, 22));
  });

  it('is shown on one line and not endlessly', () => {
    const before = manifest();
    before.checks.test = { command: `npm test\n‮\u0000--x ${'y '.repeat(50_000)}` };
    const [message] = messages(check(config(before), config({ ...manifest(), checks: {} }))).filter(
      (m) => m.startsWith('check-removed:test'),
    );
    expect(message).toContain('It ran "npm test --x y y y');
    expect(message).toContain('…" and was required.');
    expect(message!.length).toBeLessThan(250);
  });

  it('does not make a title too long', () => {
    const before = manifest();
    before.preview.routes!.push({ path: `/${'long/'.repeat(30)}` });
    const evidence = check(config(before), config(manifest()));
    expect(evidence?.title).toBe('A rule in bifrost.config.json became weaker');
    expect(evidence?.summary).toMatch(/^Preview route GET \/long\/long/);
  });

  it('keeps findings apart, and their number limited', () => {
    const before = manifest();
    before.preview.routes = [{ path: '/a' }, { path: '/a' }];
    const twice = check(config(before), config(manifest()));
    expect(messages(twice).map((m) => m.split(' | ')[0])).toEqual([
      'preview-route-removed:GET /a',
      'preview-route-removed:GET /a#2',
    ]);

    before.env.required = Array.from({ length: 500 }, (_, i) => `KEY_${i}`);
    const many = check(config(before), config(manifest()));
    expect(messages(many)).toHaveLength(100);
    expect(many?.title).toBe('502 rules in bifrost.config.json became weaker');
    expect(many?.summary).toContain('The details list the first 100 of 502 changes.');
  });
});
