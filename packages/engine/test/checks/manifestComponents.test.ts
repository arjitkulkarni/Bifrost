import { nodeId, type BifrostRepoConfigInput, type Criticality } from '@bifrost/shared';
import picomatch from 'picomatch';
import { describe, expect, it } from 'vitest';
import { weakerComponents } from '../../src/checks/manifestComponents';
import { API, config, deepFreeze } from './builders';

type ComponentInput = BifrostRepoConfigInput['components'][number];

const part = (id: string, criticality: Criticality, ...paths: string[]): ComponentInput => ({
  id,
  name: id,
  kind: 'shared',
  criticality,
  paths,
});

const compare = (base: ComponentInput[], head: ComponentInput[]) =>
  weakerComponents(
    API,
    deepFreeze(config({ components: base })),
    deepFreeze(config({ components: head })),
  );

const rules = (base: ComponentInput[], head: ComponentInput[]) =>
  compare(base, head).map((w) => w.rule);

const src = (...more: string[]) => part('api', 'high', 'src/**', ...more);
const legacy = part('legacy', 'low', 'src/legacy/**');
const a = (criticality: Criticality, ...paths: string[]) => part('a', criticality, ...paths);
const b = (criticality: Criticality, ...paths: string[]) => part('b', criticality, ...paths);

describe('weakerComponents', () => {
  it('says which paths are gone, and what is new', () => {
    const [narrowed] = compare(
      [part('api', 'critical', 'apps/api/**', 'packages/db/**')],
      [part('api', 'critical', 'apps/api/src/**', 'packages/db/**')],
    );
    expect(narrowed).toEqual({
      rule: 'paths-removed:api',
      change: 'component api covers fewer files',
      detail:
        'Removed from its paths: apps/api/**. Added: apps/api/src/**. Files that matched nothing else belong to no component now.',
      nodeIds: [nodeId.component(API, 'api')],
    });
  });

  it('says what a removed component was', () => {
    expect(compare([src(), part('db', 'critical', 'db/**', 'sql/**')], [src()])).toEqual([
      {
        rule: 'component-removed:db',
        change: 'component db was removed',
        detail:
          'It had the criticality critical and the paths db/** and sql/**. Files that matched nothing else belong to no component now.',
      },
    ]);
  });

  it('names both criticalities, and the component that took files over', () => {
    expect(compare([src()], [part('api', 'medium', 'src/**')])).toEqual([
      {
        rule: 'criticality-lowered:api',
        change: 'the criticality of component api was lowered from high to medium',
        nodeIds: [nodeId.component(API, 'api')],
      },
    ]);
    expect(compare([src()], [legacy, src()])).toEqual([
      {
        rule: 'criticality-lowered:api:legacy',
        change:
          'files of component api (criticality high) now belong to component legacy (criticality low)',
        detail: 'The paths of legacy are src/legacy/**.',
        nodeIds: [nodeId.component(API, 'api'), nodeId.component(API, 'legacy')],
      },
    ]);
  });

  it.each<[string, ComponentInput[], ComponentInput[]]>([
    ['more folders', [src()], [src('test/**')]],
    ['single files', [src()], [src('*.ts', 'package.json')]],
    ['another way to write it', [part('x', 'low', '**')], [part('x', 'low', '**/*')]],
    ['a leading ./', [part('api', 'high', './src/**')], [src()]],
    [
      'braces in another order',
      [a('high', 'src/**/*.{ts,tsx,js}')],
      [a('high', 'src/**/*.{js,tsx,ts}')],
    ],
    [
      'patterns instead of braces',
      [a('high', 'src/**/*.{ts,tsx}')],
      [a('high', 'src/**/*.ts', 'src/**/*.tsx')],
    ],
    [
      'a group instead of braces',
      [a('high', 'src/**/*.{ts,tsx}')],
      [a('high', 'src/**/*.@(ts|tsx)')],
    ],
    ['a path that never matched', [src('/lib/**')], [src()]],
    [
      'a folder with brackets',
      [a('high', 'app/\\(auth\\)/**', 'app/[[]id[]]/**')],
      [a('high', 'app/**')],
    ],
    ['a more critical part', [src()], [part('pay', 'critical', 'src/payments/**'), src()]],
    ['a less critical part that comes too late', [src()], [src(), legacy]],
    ['another name', [src()], [part('server', 'high', 'src/**')]],
    [
      'two halves',
      [a('high', 'a/**', 'b/**')],
      [part('x', 'high', 'a/**'), part('y', 'critical', 'b/**')],
    ],
    ['one of two', [a('low', 'a/**'), b('high', 'b/**')], [b('high', '{a,b}/**')]],
    [
      'what another one covered anyway',
      [part('all', 'high', 'apps/**'), a('high', 'apps/a/**')],
      [part('all', 'high', 'apps/**')],
    ],
    [
      'an id that is listed twice',
      [src(), part('api', 'low', 'docs/**')],
      [src(), part('api', 'low', 'docs/**'), legacy],
    ],
  ])('is no weakening: %s', (_, base, head) => {
    expect(rules(base, head)).toEqual([]);
  });

  it.each<[string, ComponentInput[], ComponentInput[], string]>([
    ['one level of a folder', [src()], [part('api', 'high', 'src/*')], 'paths-removed:api'],
    [
      'one kind of file less',
      [a('high', 'src/**/*.{ts,js}')],
      [a('high', 'src/**/*.ts')],
      'paths-removed:a',
    ],
    [
      'one choice of a group less',
      [a('high', '@(x|y)/**')],
      [a('high', 'x/**')],
      'paths-removed:a',
    ],
    [
      'one optional ending less',
      [a('high', 'src/*.ts?(x)')],
      [a('high', 'src/*.ts')],
      'paths-removed:a',
    ],
    [
      'one folder instead of all but one',
      [a('high', '!(web)/**')],
      [a('high', 'api/**')],
      'paths-removed:a',
    ],
    [
      'a less critical one takes the documents',
      [src()],
      [part('docs', 'low', '**/*.md'), src()],
      'criticality-lowered:api:docs',
    ],
    [
      'a less critical one takes a kind of file',
      [src()],
      [part('misc', 'low', '**/*.ts'), src()],
      'criticality-lowered:api:misc',
    ],
    [
      'two become one, with the lower criticality',
      [a('low', 'a/**'), b('high', 'b/**')],
      [a('low', '{a,b}/**')],
      'criticality-lowered:b:a',
    ],
    [
      'two exchange their files',
      [a('low', 'a/**'), b('high', 'b/**')],
      [a('high', 'b/**'), b('low', 'a/**')],
      'criticality-lowered:b',
    ],
  ])('is a weakening: %s', (_, base, head, rule) => {
    expect(rules(base, head)).toEqual([rule]);
  });

  it('agrees with the files that a repository could have', () => {
    const paths = ['a', 'b'].flatMap((top) =>
      ['', 'x/', 'x/y/'].flatMap((folder) =>
        ['i.ts', 'i.js', 'i.test.ts'].map((name) => `${top}/${folder}${name}`),
      ),
    );
    const patterns = ['a/**', 'b/**', '**', 'a/x/**', '**/*.ts', '{a,b}/*', '**/x/*.js', 'a/*.ts'];
    const levels: Criticality[] = ['low', 'high'];
    const layouts = patterns.flatMap((first) =>
      patterns.map((second, i) => [a('high', first), b(levels[i % 2]!, second)]),
    );
    const owner = (layout: ComponentInput[], path: string) =>
      layout.find((c) => picomatch(c.paths, { dot: true })(path));
    const level = (c: ComponentInput | undefined) => (c ? levels.indexOf(c.criticality!) : -1);

    const missed: string[] = [];
    for (const base of layouts) {
      for (const head of layouts) {
        const lost = paths.find((p) => level(owner(head, p)) < level(owner(base, p)));
        if (lost && compare(base, head).length === 0) {
          missed.push(`${lost}: ${JSON.stringify([base, head].map((l) => l.map((c) => c.paths)))}`);
        }
      }
    }
    expect(missed).toEqual([]);
  });

  it('says so when there is too much to compare', () => {
    const many = (count: number) =>
      Array.from({ length: count }, (_, i) => part(`c${i}`, 'low', `packages/p${i}/**`));
    const [found, ...others] = compare(many(4000), many(4000).slice(1));
    expect(others).toEqual([]);
    expect(found).toEqual({
      rule: 'components-not-compared',
      change: 'the components changed, and they are too many to be compared here',
      detail:
        'There were 4000 components with 4000 paths before and there are 3999 components with 3999 paths now. It is not known whether files lost their component or their criticality.',
    });
    // What comes before the first difference is the same, however much it is.
    expect(rules(many(4000), [...many(4000), src()])).toEqual([]);
    expect(rules([a('high', '{a,b}'.repeat(40))], [legacy])).toEqual(['components-not-compared']);
  });

  it('compares a large monorepo in reasonable time', () => {
    const packages = Array.from({ length: 300 }, (_, i) =>
      part(`c${i}`, i % 3 ? 'high' : 'low', `packages/p${i}/**`),
    );
    const started = performance.now();
    expect(rules(packages, packages.slice(1))).toEqual(['component-removed:c0']);
    expect(performance.now() - started).toBeLessThan(5_000);
  });
});
