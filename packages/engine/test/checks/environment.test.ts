import { evidenceDraftSchema, nodeId, type EvidenceDraft } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { checkEnvironment } from '../../src/checks/environment';
import type { ChangeAnalysisInput, RepoModel } from '../../src/types';
import {
  API,
  BASE_SHA,
  config,
  deepFreeze,
  envRef,
  HEAD_SHA,
  migration,
  moduleInfo,
  repo,
  WEB,
} from './builders';

const KEY = 'PAYMENTS_URL';

function run(input: {
  base?: RepoModel[];
  head: RepoModel[];
  environmentKeys?: ChangeAnalysisInput['environmentKeys'];
}): EvidenceDraft[] {
  const drafts = checkEnvironment({
    base: input.base ?? [repo({ sha: BASE_SHA })],
    head: input.head,
    prRepoKey: API,
    ...(input.environmentKeys ? { environmentKeys: input.environmentKeys } : {}),
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
  });
  for (const draft of drafts) evidenceDraftSchema.parse(draft);
  return drafts;
}

const withEnv = (
  env: NonNullable<Parameters<typeof config>[0]>['env'],
  refs = [envRef(KEY)],
): RepoModel => repo({ config: config({ env }), envRefs: refs });

const provider = (lists: Record<string, string[]>) => ({ [API]: lists });

describe('nothing to check', () => {
  it('produces no evidence when no variable is newly used', () => {
    const same = [withEnv({ required: [KEY] })];
    expect(run({ base: same, head: same })).toEqual([]);
    expect(run({ head: [repo()] })).toEqual([]);
    expect(run({ head: [] })).toEqual([]);
  });

  it('does not report an undeclared variable that the base already used', () => {
    const base = [repo({ envRefs: [envRef(KEY, 'src/old.ts', 1)] })];
    expect(run({ base, head: [repo({ envRefs: [envRef(KEY, 'src/new.ts', 8)] })] })).toEqual([]);
  });

  it('ignores variables used by other repositories', () => {
    const web = repo({ repoKey: WEB, envRefs: [{ ...envRef('VITE_API'), repoKey: WEB }] });
    expect(run({ base: [repo()], head: [repo(), web] })).toEqual([]);
  });

  it('ignores NODE_ENV and the bundler built-ins', () => {
    const refs = [
      envRef('NODE_ENV'),
      ...['MODE', 'DEV', 'PROD', 'BASE_URL', 'SSR'].map((k) =>
        envRef(k, 'src/a.ts', 1, 'import.meta.env'),
      ),
    ];
    expect(run({ head: [repo({ envRefs: refs })] })).toEqual([]);
  });

  it('does not treat process.env.MODE as a bundler built-in', () => {
    const drafts = run({ head: [repo({ envRefs: [envRef('MODE')] })] });
    expect(drafts.map((d) => d.status).sort()).toEqual(['not_run', 'warning']);
  });

  it('ignores variables that only tests use', () => {
    const head = repo({
      modules: [moduleInfo('src/setup.ts', { isTest: true })],
      envRefs: [envRef('TEST_DB', 'src/setup.ts'), envRef('TEST_DB', 'src/a.test.ts')],
    });
    expect(run({ head: [head] })).toEqual([]);
  });
});

describe('a required variable that an environment no longer lists', () => {
  const env = (environments: Record<string, string[]>, required = [KEY]) =>
    withEnv({ required, environments });
  const before = [env({ preview: [KEY], production: [KEY] })];

  it.each([
    ['taken off a list', { preview: [KEY], production: [] }, ['production']],
    ['missing in a new environment', { preview: [KEY], production: [KEY], eu: ['X'] }, ['eu']],
  ])('fails when it is %s, although the code did not change', (_, lists, missingIn) => {
    const drafts = run({ base: before, head: [env(lists)] });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      key: `environment:${API}:${KEY}`,
      status: 'failed',
      severity: 'high',
      required: true,
      details: { reason: 'newly_absent', missingIn },
    });
    expect(drafts[0]!.summary).toContain('used at src/config.ts:3');
  });

  it('trusts the provider over the list of the manifest', () => {
    const [draft] = run({
      base: before,
      head: [env({ preview: [KEY], production: [] })],
      environmentKeys: provider({ production: [KEY] }),
    });
    expect(draft!.status).toBe('passed');
  });

  it('reports neither older gaps nor optional variables nor reordered lists', () => {
    const gap = [env({ preview: [KEY], production: [] })];
    expect(run({ base: gap, head: [env({ production: [], preview: [KEY, 'X'] })] })).toEqual([]);
    expect(run({ base: before, head: [env({ production: [KEY], preview: [KEY] })] })).toEqual([]);
    const optional = (lists: Record<string, string[]>) =>
      withEnv({ optional: [KEY], environments: lists });
    expect(
      run({ base: [optional({ production: [KEY] })], head: [optional({ production: [] })] }),
    ).toEqual([]);
  });
});

describe('a variable the manifest does not declare', () => {
  it('warns with the place it is used, and reports that no environment was compared', () => {
    const drafts = run({
      head: [repo({ envRefs: [envRef(KEY, 'src/b.ts', 9), envRef(KEY, 'src/a.ts', 4)] })],
    });
    expect(drafts.map((d) => [d.key, d.status])).toEqual([
      [`environment:${API}`, 'not_run'],
      [`environment:${API}:${KEY}`, 'warning'],
    ]);
    const warning = drafts[1]!;
    expect(warning).toMatchObject({
      category: 'environment',
      required: false,
      executor: 'static',
      source: { file: 'src/a.ts', line: 4, baseSha: BASE_SHA, headSha: HEAD_SHA },
    });
    expect(warning.summary).toContain('src/a.ts:4 and src/b.ts:9');
    expect(warning.relatedNodeIds).toEqual([
      nodeId.envVar(API, KEY),
      nodeId.module(API, 'src/a.ts'),
      nodeId.module(API, 'src/b.ts'),
    ]);
  });

  it('links a use inside a migration to the migration node', () => {
    const file = 'migrations/001.js';
    const head = repo({ migrations: [migration(file, [])], envRefs: [envRef(KEY, file)] });
    const warning = run({ head: [head] }).find((d) => d.status === 'warning')!;
    expect(warning.relatedNodeIds).toEqual([nodeId.envVar(API, KEY), nodeId.migration(API, file)]);
  });

  it('warns rather than fails when it is missing, because it may be optional', () => {
    const [draft] = run({
      head: [repo({ envRefs: [envRef(KEY)] })],
      environmentKeys: provider({ production: ['OTHER'] }),
    });
    expect(draft).toMatchObject({ status: 'warning', details: { missingIn: ['production'] } });
    expect(draft!.summary).toContain('whether the code works without it is not known');
    expect(draft!.summary).toContain('It is not set in production');
  });

  it('says so when there is no readable manifest at all', () => {
    const drafts = run({ head: [repo({ config: null, envRefs: [envRef(KEY)] })] });
    expect(drafts.find((d) => d.status === 'warning')!.summary).toContain(
      'no readable bifrost.config.json',
    );
  });

  it('warns when the PR removes the declaration of a variable that is still used', () => {
    const drafts = run({
      base: [withEnv({ required: [KEY] })],
      head: [withEnv({})],
      environmentKeys: provider({ production: [] }),
    });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      status: 'warning',
      // What is set in production did not change, so it is not part of this claim.
      details: { reason: 'no_longer_declared', environments: [], missingIn: [] },
    });
  });
});

describe('a required variable', () => {
  it('fails for each known environment that lacks it', () => {
    const [draft, ...rest] = run({
      head: [withEnv({ required: [KEY], environments: { staging: [] } })],
      environmentKeys: provider({ production: ['OTHER'], preview: [KEY] }),
    });
    expect(rest).toEqual([]);
    expect(draft).toMatchObject({
      key: `environment:${API}:${KEY}`,
      status: 'failed',
      severity: 'high',
      required: true,
      title: `${KEY} is not set in production and staging`,
    });
    expect(draft!.details.environments).toEqual([
      { name: 'preview', defined: true, source: 'provider' },
      { name: 'production', defined: false, source: 'provider' },
      { name: 'staging', defined: false, source: 'manifest' },
    ]);
    expect(draft!.relatedNodeIds).toContain(nodeId.environment(API, 'staging'));
  });

  it('is less severe when only a development environment lacks it', () => {
    const [draft] = run({
      head: [withEnv({ required: [KEY] })],
      environmentKeys: provider({ production: [KEY], development: [] }),
    });
    expect(draft).toMatchObject({ status: 'failed', severity: 'medium', required: true });
  });

  it('passes when every known environment has it, without vouching for the code that reads it', () => {
    const [draft] = run({
      head: [withEnv({ required: [KEY] })],
      environmentKeys: provider({ production: [KEY] }),
    });
    expect(draft).toMatchObject({ status: 'passed', severity: 'info', required: false });
    expect(draft!.summary).toContain('never values');
    expect(draft!.relatedNodeIds).toEqual([nodeId.envVar(API, KEY)]);
  });

  it('is checked when the manifest newly requires it, even without a use in code', () => {
    const [draft] = run({
      base: [withEnv({}, [])],
      head: [withEnv({ required: [KEY] }, [])],
      environmentKeys: provider({ production: [] }),
    });
    expect(draft).toMatchObject({
      status: 'failed',
      source: { file: 'bifrost.config.json' },
      details: { reason: 'newly_required' },
    });
  });

  it('is not_run, never passed, when no environment is known', () => {
    const drafts = run({ head: [withEnv({ required: [KEY] })] });
    expect(drafts).toHaveLength(1);
    expect(drafts[0]).toMatchObject({
      key: `environment:${API}`,
      status: 'not_run',
      required: false,
      details: { variables: [KEY] },
    });
    expect(drafts[0]!.summary).toContain('nothing was compared');
  });

  it('treats environment lists of other repositories as unknown', () => {
    const drafts = run({
      head: [withEnv({ required: [KEY] })],
      environmentKeys: { [WEB]: { production: [KEY] } },
    });
    expect(drafts.map((d) => d.status)).toEqual(['not_run']);
  });
});

describe('an optional variable', () => {
  it('passes even when it is missing, and says so', () => {
    const [draft] = run({
      head: [withEnv({ optional: [KEY] })],
      environmentKeys: provider({ production: [] }),
    });
    expect(draft).toMatchObject({ status: 'passed', required: false });
    expect(draft!.title).toContain('optional and not set in production');
  });
});

describe('known environments', () => {
  it('lets the provider list override the manifest list of the same environment', () => {
    const [draft] = run({
      head: [withEnv({ required: [KEY], environments: { production: [KEY] } })],
      environmentKeys: provider({ production: [] }),
    });
    expect(draft!.status).toBe('failed');
  });
});

describe('safety', () => {
  it('never shows values, even when someone pasted them into a list', () => {
    const drafts = run({
      head: [
        withEnv({
          required: [`${KEY}=sk_live_secret`],
          environments: {
            production: ['OTHER=sk_live_secret'],
            staging: [`${KEY}=sk_live_secret`],
          },
        }),
      ],
      environmentKeys: provider({ preview: ['THIRD=sk_live_secret'] }),
    });
    expect(drafts[0]!.details.missingIn).toEqual(['preview', 'production']);
    expect(JSON.stringify(drafts)).not.toContain('sk_live_secret');
    // Nor the names of unrelated variables.
    expect(JSON.stringify(drafts)).not.toContain('OTHER');
  });

  it('handles prototype-polluting names as ordinary names', () => {
    const refs = ['__proto__', 'constructor', 'hasOwnProperty'].map((k) => envRef(k));
    const drafts = run({
      head: [withEnv({ required: ['__proto__', 'constructor'] }, refs)],
      environmentKeys: provider({ production: ['constructor'] }),
    });
    expect(drafts.map((d) => [d.details.variable, d.status])).toEqual([
      ['__proto__', 'failed'],
      ['constructor', 'passed'],
      ['hasOwnProperty', 'warning'],
    ]);
    const hostileRepo = checkEnvironment({
      base: [],
      head: [repo({ repoKey: '__proto__', envRefs: [envRef(KEY)] })],
      prRepoKey: '__proto__',
      environmentKeys: {},
      baseSha: BASE_SHA,
      headSha: HEAD_SHA,
    });
    expect(hostileRepo.map((d) => d.status)).toContain('not_run');
  });

  it('is deterministic, order-independent and does not mutate its input', () => {
    const refs = [envRef('B'), envRef('A', 'src/z.ts'), envRef('A', 'src/a.ts'), envRef('C')];
    const build = (reverse: boolean) =>
      deepFreeze({
        head: [withEnv({ required: ['A'] }, reverse ? [...refs].reverse() : refs)],
        environmentKeys: provider(
          reverse ? { preview: [], production: ['A'] } : { production: ['A'], preview: [] },
        ),
      });
    const first = run(build(false));
    expect(run(build(true))).toEqual(first);
    expect(first.map((d) => d.key)).toEqual([...first.map((d) => d.key)].sort());
  });
});
