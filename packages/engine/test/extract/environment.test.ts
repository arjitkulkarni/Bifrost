import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { extract } from './helpers';

const refs = (files: FileMap | string): string[] =>
  extract(typeof files === 'string' ? { 'src/a.ts': files } : files)
    .envRefs.map((r) => `${r.key} ${r.kind} ${r.file}:${r.location.line}`)
    .sort();

describe('environment variables', () => {
  it('finds dot access, literal brackets and destructuring', () => {
    expect(
      refs(`const a = process.env.DOT;
const b = process.env['BRACKET'];
const { ONE, TWO: two, THREE = 'x' } = process.env;
const c = import.meta.env.VITE_DOT;
const { VITE_ONE } = import.meta.env;
const env = process.env;
env.ALIASED;`),
    ).toEqual([
      'ALIASED process.env src/a.ts:7',
      'BRACKET process.env src/a.ts:2',
      'DOT process.env src/a.ts:1',
      'ONE process.env src/a.ts:3',
      'THREE process.env src/a.ts:3',
      'TWO process.env src/a.ts:3',
      'VITE_DOT import.meta.env src/a.ts:4',
      'VITE_ONE import.meta.env src/a.ts:5',
    ]);
  });

  it('reads the keys of a schema that validates the whole environment', () => {
    expect(
      refs(`import { z } from 'zod';
export const env = z.object({ DATABASE_URL: z.string(), PORT: z.coerce.number() }).parse(process.env);`),
    ).toEqual(['DATABASE_URL process.env src/a.ts:2', 'PORT process.env src/a.ts:2']);
  });

  it('ignores computed keys, writes, tests and other objects named env', () => {
    expect(
      refs({
        'src/a.ts': `declare const name: string;
process.env[name];
process.env.WRITTEN = 'x';
const env = { FAKE: 1 };
env.FAKE;`,
        'src/a.test.ts': `process.env.ONLY_IN_TEST;`,
      }),
    ).toEqual([]);
  });

  it('attributes references to their component', () => {
    const model = extract({
      'bifrost.config.json': JSON.stringify({
        components: [
          { id: 'api', name: 'API', kind: 'backend', paths: ['api/**'] },
          { id: 'web', name: 'Web', kind: 'frontend', paths: ['web/**'] },
        ],
      }),
      'api/a.ts': 'process.env.A;',
      'web/b.ts': 'import.meta.env.VITE_B;',
      'scripts/c.ts': 'process.env.C;',
    });
    expect(model.envRefs.map((r) => [r.key, r.componentKey])).toEqual([
      ['A', 'api'],
      ['C', undefined],
      ['VITE_B', 'web'],
    ]);
  });
});
