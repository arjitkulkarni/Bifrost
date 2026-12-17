import picomatch from 'picomatch';
import { describe, expect, it } from 'vitest';
import { commonPath, examplesOf, folderOf, globsOf } from '../../src/checks/globExamples';

const matches = (pattern: string, path: string) => picomatch(pattern, { dot: true })(path);

const texts = (pattern: string) => globsOf(pattern)?.map((parts) => parts.join('/'));

describe('globsOf', () => {
  it.each([
    ['src/**', ['src/**/*']],
    ['./src/*.ts', ['src/*.ts']],
    ['src/*.{ts,tsx}', ['src/*.ts', 'src/*.tsx']],
    ['{a,b}/{c,d}', ['a/c', 'a/d', 'b/c', 'b/d']],
    ['{a,{b,c}}/x', ['a/x', 'b/x', 'a/x', 'c/x']],
    ['apps/@(api|web)/**', ['apps/api/**/*', 'apps/web/**/*']],
    ['src/*.ts?(x)', ['src/*.ts', 'src/*.tsx']],
    ['v{1..9}/*', ['v1/*', 'v9/*']],
    // No path starts or ends with a slash.
    ['/src/**', []],
    ['src/', []],
  ])('splits %s into patterns without alternatives', (pattern, expected) => {
    expect(texts(pattern)).toEqual(expected);
  });

  it('gives up on a pattern with more alternatives than anybody writes', () => {
    expect(globsOf('{a,b}'.repeat(9))).toHaveLength(512);
    expect(globsOf('{a,b}'.repeat(10))).toBeNull();
    expect(globsOf('{a,b}'.repeat(5000))).toBeNull();
  });
});

describe('examplesOf', () => {
  it.each([
    '**',
    '**/*.ts',
    'src/**',
    'src/**/*.test.{ts,tsx}',
    'apps/*/src/**/index.ts',
    'apps/!(web)/**',
    'app/\\(auth\\)/**',
    'app/[[]id[]]/page.tsx',
    'src/[a-c]*.ts',
    'src/???.ts',
    'src/@(a|b)/+(x|y).ts',
    '.github/**',
    'package.json',
  ])('names files that %s matches', (pattern) => {
    const examples = examplesOf(globsOf(pattern)!);
    expect(examples.length).toBeGreaterThan(0);
    for (const path of examples) expect([path, matches(pattern, path)]).toEqual([path, true]);
  });

  it('looks into folders below a pattern as well', () => {
    expect(examplesOf(globsOf('src/**')!)).toEqual(['src/x.y', 'src/x/x.y', 'src/x/y/x.y']);
  });
});

describe('commonPath', () => {
  const common = (a: string, b: string) => {
    const [[one], [other]] = [globsOf(a)!, globsOf(b)!];
    return commonPath(one!, other!);
  };

  it.each([
    ['src/**', 'src/**'],
    ['src/**', '**/*.ts'],
    ['apps/*/src/**', '**/src/api/**'],
    ['apps/api/**', 'apps/*/src/*.ts'],
    ['**/api/**', 'src/**/v1/*.ts'],
    ['src/api*.ts', 'src/*.test.ts'],
    ['**', 'a/b/c/d/e.ts'],
    ['a/**/b/**/c', '**/b/x/**'],
  ])('is matched by both %s and %s', (a, b) => {
    for (const path of [common(a, b), common(b, a)]) {
      expect(path).not.toBeNull();
      expect([path, matches(a, path!), matches(b, path!)]).toEqual([path, true, true]);
    }
  });

  it.each([
    ['src/**', 'lib/**'],
    ['src/*.ts', 'src/*.tsx'],
    ['apps/api/**', 'apps/web/**'],
    ['a/b', 'a/b/c'],
    ['a/*/c', 'a/b/d'],
    ['**/*.ts', 'docs/*.md'],
  ])('does not exist for %s and %s', (a, b) => {
    expect(common(a, b)).toBeNull();
    expect(common(b, a)).toBeNull();
  });

  it('is found without trying every way through many wildcards', () => {
    const started = performance.now();
    expect(common(`${'**/a/'.repeat(60)}x`, `${'**/b/'.repeat(60)}y`)).toBeNull();
    expect(performance.now() - started).toBeLessThan(2_000);
  });
});

describe('folderOf', () => {
  it.each([
    ['apps/api/**', 'apps/api/'],
    ['./apps/api/*.ts', 'apps/api/'],
    ['src/{a,b}/**', 'src/'],
    ['src/index.ts', 'src/'],
    ['app/\\(auth\\)/**', 'app/'],
    ['**/*.ts', ''],
    ['package.json', ''],
  ])('is the fixed beginning of %s', (pattern, folder) => {
    expect(folderOf(pattern)).toBe(folder);
  });
});
