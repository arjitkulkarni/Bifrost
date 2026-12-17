import { describe, expect, it } from 'vitest';
import { parseRepoConfig, type BifrostRepoConfig } from '@bifrost/shared';
import { extractRepoModel } from '../../src/extract';
import { DEFAULT_TEST_PATTERNS } from '../../src/extract/core/config';
import type { FileMap } from '../../src/types';
import { extract, snapshot } from './helpers';

const CONFIG = {
  version: 1,
  components: [
    { id: 'api', name: 'API', kind: 'backend', paths: ['api/**'] },
    { id: 'web', name: 'Web', kind: 'frontend', paths: ['web/**'] },
  ],
};

const moduleOf = (files: FileMap, file: string) =>
  extract(files).modules.find((m) => m.file === file)!;

describe('imports', () => {
  const resolved = (files: FileMap, file = 'src/a.ts') =>
    moduleOf(files, file).imports.map(
      (i) => `${i.line} ${i.specifier} -> ${i.resolvedFile ?? 'external'}`,
    );

  it('resolves extension variants, index files and every import form', () => {
    expect(
      resolved({
        'src/a.ts': `import x from './ts-file';
import './js-for-ts.js';
import { y } from './folder';
export * from './jsx';
export { z } from './mod.mjs';
const lazy = import('./lazy');
const cjs = require('./data.json');
type T = import('./types').T;
import react from 'react';`,
        'src/ts-file.ts': 'export default 1;',
        'src/js-for-ts.ts': 'export {};',
        'src/folder/index.tsx': 'export const y = 1;',
        'src/jsx.jsx': 'export const j = 1;',
        'src/mod.mts': 'export const z = 1;',
        'src/lazy.js': 'export {};',
        'src/data.json': '{}',
        'src/types.d.ts': 'export type T = 1;',
      }),
    ).toEqual([
      '1 ./ts-file -> src/ts-file.ts',
      '2 ./js-for-ts.js -> src/js-for-ts.ts',
      '3 ./folder -> src/folder/index.tsx',
      '4 ./jsx -> src/jsx.jsx',
      '5 ./mod.mjs -> src/mod.mts',
      '6 ./lazy -> src/lazy.js',
      '7 ./data.json -> src/data.json',
      '8 ./types -> src/types.d.ts',
      '9 react -> external',
    ]);
  });

  it('resolves tsconfig paths (with comments and extends), baseUrl, workspaces and package imports', () => {
    expect(
      resolved(
        {
          'package.json': '{"workspaces":["packages/*","apps/*"]}',
          'tsconfig.base.json':
            '{ /* shared */ "compilerOptions": { "baseUrl": ".", "paths": { "@lib/*": ["packages/lib/src/*"], }, } }',
          'apps/web/tsconfig.json': '{"extends":"../../tsconfig.base.json"}',
          'apps/web/package.json': '{"name":"web","imports":{"#env":"./src/env.ts"}}',
          'apps/web/src/env.ts': 'export {};',
          'apps/web/src/a.ts': `import '@lib/one';\nimport '@acme/lib';\nimport '@acme/lib/two';\nimport '#env';\nimport '@acme/other';`,
          'packages/lib/package.json':
            '{"name":"@acme/lib","exports":{".":"./src/index.ts","./two":{"import":"./src/two.ts"}}}',
          'packages/lib/src/index.ts': 'export {};',
          'packages/lib/src/one.ts': 'export {};',
          'packages/lib/src/two.ts': 'export {};',
        },
        'apps/web/src/a.ts',
      ),
    ).toEqual([
      '1 @lib/one -> packages/lib/src/one.ts',
      '2 @acme/lib -> packages/lib/src/index.ts',
      '3 @acme/lib/two -> packages/lib/src/two.ts',
      '4 #env -> apps/web/src/env.ts',
      '5 @acme/other -> external',
    ]);
  });

  it('reports a broken relative import but not packages or assets', () => {
    const model = extract({
      'src/a.ts': `import './missing';\nimport 'left-pad';\nimport './style.css';\nimport logo from './logo.svg';`,
    });
    expect(model.diagnostics.filter((d) => d.code === 'unresolved_import')).toMatchObject([
      { location: { file: 'src/a.ts', line: 1 } },
    ]);
  });
});

describe('exports', () => {
  it('lists ES and CommonJS exports', () => {
    expect(
      moduleOf(
        {
          'src/a.ts': `export const a = 1, b = 2;\nexport function c() {}\nexport default class D {}\nexport type E = 1;\nconst f = 1;\nexport { f as g };\nexport * from './b';`,
          'src/b.ts': 'export const fromB = 1;',
        },
        'src/a.ts',
      ).exports,
    ).toEqual(['E', 'a', 'b', 'c', 'default', 'fromB', 'g']);
    expect(moduleOf({ 'a.js': 'exports.x = 1;\nmodule.exports.y = 2;' }, 'a.js').exports).toEqual([
      'x',
      'y',
    ]);
    expect(moduleOf({ 'a.js': 'module.exports = { x: 1 };' }, 'a.js').exports).toEqual([
      'default',
      'x',
    ]);
  });
});

describe('tests', () => {
  it('marks test files and what they cover, one level deep', () => {
    const model = extract({
      'bifrost.config.json': JSON.stringify(CONFIG),
      'api/a.ts': `import './b';\nexport {};`,
      'api/b.ts': `import './c';\nexport {};`,
      'api/c.ts': 'export {};',
      'api/a.test.ts': `import './a';\nimport { it } from 'vitest';`,
    });
    expect(model.tests).toEqual([
      {
        repoKey: 'acme/app',
        file: 'api/a.test.ts',
        componentKey: 'api',
        importedFiles: ['api/a.ts', 'api/b.ts'],
      },
    ]);
    expect(model.modules.filter((m) => m.isTest).map((m) => m.file)).toEqual(['api/a.test.ts']);
  });

  it('follows the configured patterns exactly', () => {
    const config = { ...CONFIG, tests: { patterns: ['checks/**'] } };
    const model = extract({
      'bifrost.config.json': JSON.stringify(config),
      'checks/a.ts': 'export {};',
      'api/a.test.ts': 'export {};',
    });
    expect(model.tests.map((t) => t.file)).toEqual(['checks/a.ts']);
  });

  it('also recognises JavaScript tests when the patterns were not chosen', () => {
    expect(
      extract({ 'a.test.js': '', '__tests__/b.jsx': '', 'c.js': '' }).tests.map((t) => t.file),
    ).toEqual(['__tests__/b.jsx', 'a.test.js']);
  });
});

describe('configuration', () => {
  it('keeps the default test patterns in step with the shared schema', () => {
    const parsed = parseRepoConfig(CONFIG);
    expect(parsed.ok && parsed.config.tests.patterns).toEqual(DEFAULT_TEST_PATTERNS);
  });

  it('assigns components by path and leaves other files without one', () => {
    const model = extract({
      'bifrost.config.json': JSON.stringify(CONFIG),
      'api/a.ts': '',
      'web/b.ts': '',
      'c.ts': '',
    });
    expect(model.modules.map((m) => [m.file, m.componentKey])).toEqual([
      ['api/a.ts', 'api'],
      ['c.ts', undefined],
      ['web/b.ts', 'web'],
    ]);
    expect(model.config?.components).toHaveLength(2);
    expect(model.diagnostics).toEqual([]);
  });

  it.each([
    ['missing', undefined, 'config_missing'],
    ['not JSON', '{ nope', 'config_invalid'],
    ['wrong shape', '{"components":[]}', 'config_invalid'],
    ['not an object', '42', 'config_invalid'],
    [
      'unsafe glob',
      JSON.stringify({
        components: [{ id: 'a', name: 'A', kind: 'backend', paths: [`${'**/*a'.repeat(20)}`] }],
      }),
      'config_invalid',
    ],
  ])('%s: config is null and the reason is reported', (_name, text, code) => {
    const model = extract({
      'a.ts': 'export {};',
      ...(text === undefined ? {} : { 'bifrost.config.json': text }),
    });
    expect(model.config).toBeNull();
    expect(model.modules[0]?.componentKey).toBeUndefined();
    expect(model.diagnostics.map((d) => d.code)).toEqual([code]);
  });

  it('accepts an override and treats null as no configuration', () => {
    const parsed = parseRepoConfig(CONFIG);
    const config = (parsed as { config: BifrostRepoConfig }).config;
    const files = { 'bifrost.config.json': '{ broken', 'api/a.ts': '' };
    expect(
      extractRepoModel(snapshot(files), { configOverride: config }).modules[0]?.componentKey,
    ).toBe('api');
    const none = extractRepoModel(snapshot(files), { configOverride: null });
    expect(none.config).toBeNull();
    expect(none.diagnostics).toEqual([]);
  });

  it('reports files the provider could not load', () => {
    const model = extractRepoModel({
      ...snapshot({}),
      truncated: { reason: 'size limit', skippedFiles: 12 },
    });
    expect(model.diagnostics).toContainEqual(
      expect.objectContaining({ code: 'file_limit', message: expect.stringContaining('12') }),
    );
  });
});
