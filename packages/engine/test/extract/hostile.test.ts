import { describe, expect, it, vi } from 'vitest';
import { extractRepoModel } from '../../src/extract';
import type { FileMap } from '../../src/types';
import { endpoint, extract, loadExample, snapshot, structure } from './helpers';

/** Repository content is untrusted: it may not crash, stall or corrupt the analysis, nor run. */

const EXPRESS = `import express from 'express';\nconst app = express();\n`;

/** Generous for slow machines, far below what an exponential path would need. */
const LIMIT_MS = 8000;

function timed(files: FileMap) {
  const start = performance.now();
  const model = extract(files);
  expect(performance.now() - start).toBeLessThan(LIMIT_MS);
  return model;
}

describe('names from source code', () => {
  it('treats __proto__, constructor and friends as ordinary field names', () => {
    const model = extract({
      'src/app.ts': `${EXPRESS}
interface Odd { '__proto__': { polluted: string }; constructor: number; hasOwnProperty: string; toString: string; ok: boolean }
declare const odd: Odd;
app.get('/x', (req, res) => res.json(odd));
app.get('/constructor/__proto__', (req, res) => res.json({ ['__proto__']: 1, valueOf: 2 }));`,
      'src/models.ts': `import mongoose from 'mongoose';
export const M = mongoose.model('constructor', new mongoose.Schema({ constructor: String, ['__proto__']: { type: Number } }));
M.find({ ['__proto__']: 1 });`,
      'src/env.ts': `process.env.__proto__; process.env.constructor; process.env['__proto__'];`,
      'src/client.ts': `const d = await (await fetch('/api/x')).json(); console.log(d.__proto__.polluted, d.constructor, d['__proto__']);\nexport {};`,
      'migrations/1-x.js': `export const up = (db) => db.collection('__proto__').updateMany({}, { $unset: { ['__proto__']: '', constructor: '' } });`,
    });
    const properties = endpoint(model, 'GET /x').response!.properties!;
    expect(Object.keys(properties).sort()).toEqual(
      expect.arrayContaining(['constructor', 'hasOwnProperty', 'ok', 'toString']),
    );
    expect(Object.getPrototypeOf(properties)).toBeNull();
    expect(Object.keys(model.dbModels[0]!.fields)).toEqual(
      expect.arrayContaining(['constructor', '__proto__']),
    );
    expect(model.migrations[0]!.operations.map((o) => o.field)).toEqual([
      '__proto__',
      'constructor',
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it('accepts hostile file names without escaping the repository', () => {
    const files = JSON.parse(
      '{"../../etc/passwd.ts":"export {}","/abs.ts":"export {}","a/../../b.ts":"export {}","__proto__":"x","__proto__.ts":"export {}","constructor.ts":"export {}","win\\\\dir\\\\c.ts":"export {}","":"x","a\\u0000b.ts":"export {}"}',
    ) as FileMap;
    expect(
      extract(files)
        .modules.map((m) => m.file)
        .sort(),
    ).toEqual(['__proto__.ts', 'abs.ts', 'constructor.ts', 'win/dir/c.ts']);
  });
});

describe('source that cannot be parsed', () => {
  it('keeps what can be recovered and reports the syntax error', () => {
    const model = extract({
      'src/app.ts': `${EXPRESS}app.get('/ok', (req, res) => res.json({ id: 1 }));\napp.get('/broken', (req, res) => { res.json({ id: ;\n`,
      'src/noise.ts': '}}}} <<<<<<< HEAD \u0000\u0001 ` ${',
      'src/binary.ts': '�￾\u0000PNG',
    });
    expect(structure(endpoint(model, 'GET /ok').response)).toEqual({ id: 'number' });
    const files = model.diagnostics
      .filter((d) => d.code === 'parse_error')
      .map((d) => d.location?.file);
    expect(new Set(files)).toEqual(new Set(['src/app.ts', 'src/binary.ts', 'src/noise.ts']));
  });

  it.each([
    ['parentheses', `const x = ${'('.repeat(20_000)}1${')'.repeat(20_000)};`],
    ['arrays', `const x = ${'['.repeat(20_000)}${']'.repeat(20_000)};`],
    ['unclosed blocks', '{'.repeat(50_000)],
    ['arrow functions', `const x = ${'() => '.repeat(5000)}1;`],
    ['member chains', `x${'.a'.repeat(20_000)};`],
    ['call chains', `x${'.a()'.repeat(5000)};`],
    ['types', `type T = ${'Array<'.repeat(5000)}1${'>'.repeat(5000)};`],
  ])('deeply nested %s are skipped with a diagnostic', (_name, code) => {
    const model = timed({
      'src/deep.ts': code,
      'src/app.ts': `${EXPRESS}app.get('/ok', (req, res) => res.json({ id: 1 }));`,
    });
    expect(model.endpoints).toHaveLength(1);
    const reported = model.diagnostics
      .filter((d) => d.location?.file === 'src/deep.ts')
      .map((d) => d.code);
    expect(['parse_error', 'file_limit']).toContain(reported[0]);
  });

  it('handles nesting just below the limit inside a response', () => {
    const depth = 150;
    const model = timed({
      'src/app.ts': `${EXPRESS}app.get('/x', (req, res) => res.json(${'{ a: '.repeat(depth)}1${' }'.repeat(depth)}));`,
    });
    expect(endpoint(model, 'GET /x')).toBeDefined();
  });

  it('copes with long concatenations and very long lines', () => {
    const model = timed({
      'src/a.ts': `const x = ${Array.from({ length: 5000 }, (_, i) => `'${i}'`).join(' + ')};\nfetch('/api/' + x);`,
      'src/app.ts': `${EXPRESS}app.get('/${'a/'.repeat(5000)}', (req, res) => res.json({ id: 1 }));`,
    });
    expect(model.endpoints).toHaveLength(1);
  });
});

describe('cycles', () => {
  it('terminates on cyclic imports, routers, values, types and wrappers', () => {
    const model = timed({
      'src/a.ts': `import { b } from './b';\nexport const a = b;\nexport * from './b';\nexport interface Node { id: string; next: Node; children: Node[] }`,
      'src/b.ts': `import { a } from './a';\nexport const b = a;\nexport * from './a';`,
      'src/app.ts': `import express, { Router } from 'express';
import { a, type Node } from './a';
declare const node: Node;
type Loop = { [K in keyof Loop]: Loop[K] };
type Deep<T> = { value: T; more: Deep<T[]> };
declare const deep: Deep<string>;
const app = express();
const r1 = Router();
const r2 = Router();
r1.use('/one', r2);
r2.use('/two', r1);
r1.get('/x', (req, res) => res.json(node));
app.use('/r', r1);
app.get('/deep', (req, res) => res.json(deep));
app.get('/a', (req, res) => res.json(a));
function ping(res, n) { return pong(res, n); }
function pong(res, n) { return n ? ping(res, n - 1) : res.json({ done: true }); }
app.get('/pp', (req, res) => ping(res, 3));
const self = { self: null as any };
self.self = self;
app.get('/self', (req, res) => res.json(self));`,
      'src/client.ts': `async function request(path) { const r = await fetch(path); if (r.status === 401) return request(path); return r.json(); }
const x = await request('/r/x');
console.log(x.next.next.id, x.children[0].children[0].id);
export {};`,
    });
    expect(model.endpoints.some((e) => e.path === '/r/x')).toBe(true);
    expect(structure(endpoint(model, 'GET /pp').response)).toEqual({ done: 'boolean' });
    const response = endpoint(model, 'GET /r/x').response!;
    expect(response.properties?.next?.shape.kind).toBe('unknown');
    expect(model.consumers.map((c) => c.path)).toEqual(['/r/x']);
  });
});

describe('very large types', () => {
  it('summarises huge unions and objects instead of listing them', () => {
    const literals = Array.from({ length: 5000 }, (_, i) => `'v${i}'`).join('\n  | ');
    const fields = Array.from({ length: 3000 }, (_, i) => `f${i}: number`).join(';\n  ');
    const variants = Array.from({ length: 400 }, (_, i) => `{ kind: ${i}; v${i}: string }`).join(
      '\n  | ',
    );
    const model = timed({
      'src/app.ts': `${EXPRESS}
declare const a: { status: ${literals} };
declare const b: { ${fields} };
declare const c: ${variants};
app.get('/a', (req, res) => res.json(a));
app.get('/b', (req, res) => res.json(b));
app.get('/c', (req, res) => res.json(c));`,
    });
    expect(structure(endpoint(model, 'GET /a').response)).toEqual({ status: 'string' });
    expect(endpoint(model, 'GET /b').response).toEqual({ kind: 'unknown' });
    expect(endpoint(model, 'GET /c').response).toEqual({ kind: 'unknown' });
    expect(JSON.stringify(model).length).toBeLessThan(200_000);
  });

  it('survives exponential type instantiation', () => {
    const steps = Array.from(
      { length: 30 },
      (_, i) => `type T${i + 1} = { a: T${i}; b: T${i} };`,
    ).join('\n');
    const model = timed({
      'src/app.ts': `${EXPRESS}type T0 = { x: number };\n${steps}\ndeclare const t: T30;\napp.get('/x', (req, res) => res.json(t));`,
    });
    expect(JSON.stringify(model).length).toBeLessThan(2_000_000);
  });
});

describe('patterns and texts that punish naive matching', () => {
  it('stays linear on adversarial strings', () => {
    const long = 'a'.repeat(50_000);
    timed({
      'bifrost.config.json': JSON.stringify({
        components: [{ id: 'a', name: 'A', kind: 'backend', paths: ['+(a|aa)+(a|aa)+(a|aa)b'] }],
        tests: { patterns: ['**/**/**/**/**/**/**/**/*.test.ts'] },
      }),
      [`${'a/'.repeat(200)}a.ts`]: 'export {};',
      'src/app.ts': `${EXPRESS}app.get('/${':a'.repeat(5000)}?', (req, res) => res.json({}));\napp.get('{${long}', (req, res) => res.json({}));`,
      'src/client.ts': `fetch('http://${long}');\nfetch('/${'?'.repeat(50_000)}');\nfetch('${'/'.repeat(50_000)}x');`,
    });
  });

  it('reads pathological SQL in linear time', () => {
    timed({
      'migrations/1.sql': `CREATE TRIGGER t BEGIN ${'a;'.repeat(200_000)}`,
      'migrations/2.sql': `${'/*'.repeat(200_000)}`,
      'migrations/3.sql': `${"'".repeat(200_001)}`,
      'migrations/4.sql': `ALTER TABLE a ${'ADD b int,'.repeat(30_000)} DROP c;`,
      'migrations/5.sql': `${'$a$'.repeat(100_001)}`,
      'migrations/6.sql': `SELECT ${'('.repeat(100_000)};`,
      'migrations/7.sql': '\n'.repeat(300_000) + 'DROP TABLE x;',
    });
  });

  it('bounds loops that multiply in migrations', () => {
    const list = `[${Array.from({ length: 200 }, (_, i) => i).join(',')}]`;
    const model = timed({
      'migrations/1-x.js': `const L = ${list};
export async function up(db) {
  for (const a of L) for (const b of L) for (const c of L) for (const d of L) await db.collection('c' + a + b + c + d).drop();
}`,
    });
    const [migration] = model.migrations;
    expect(migration!.operations.length).toBeLessThanOrEqual(500);
    expect(model.diagnostics.some((d) => d.code === 'unsupported_migration')).toBe(true);
  });
});

describe('purity', () => {
  it('never runs repository code', () => {
    const marker = '__executedByAnalysis';
    const code = `globalThis.${marker} = true; process.exit(1); throw new Error('ran');`;
    extract({
      'src/a.js': code,
      'bifrost.config.js': code,
      'migrations/1-x.js': `${code}\nexport const up = () => { ${code} };`,
      'src/app.ts': `${EXPRESS}app.get(eval('${marker} = 1'), () => {});\napp.get(\`\${(() => { ${code} })()}\`, () => {});`,
    });
    expect((globalThis as Record<string, unknown>)[marker]).toBeUndefined();
  });

  it('gives deep-equal results for equal inputs, whatever the order of the files', () => {
    const files = loadExample('demo-api');
    const reversed = Object.fromEntries(Object.entries(files).reverse());
    const first = extractRepoModel(snapshot(files));
    expect(extractRepoModel(snapshot(files))).toEqual(first);
    expect(JSON.stringify(extractRepoModel(snapshot(reversed)))).toBe(JSON.stringify(first));
  });

  it('does not change its input and returns plain data', () => {
    const input = snapshot(loadExample('demo-api'));
    Object.freeze(input.files);
    Object.freeze(input);
    const before = JSON.stringify(input);
    const model = extractRepoModel(input);
    expect(JSON.stringify(input)).toBe(before);
    expect(JSON.parse(JSON.stringify(model))).toEqual(
      JSON.parse(JSON.stringify(structuredClone(model))),
    );
  });

  it('reads neither the clock nor randomness nor the environment', () => {
    const random = vi.spyOn(Math, 'random');
    const now = vi.spyOn(Date, 'now');
    try {
      extract({
        'src/app.ts': `${EXPRESS}app.get(process.env.PATH, () => {});`,
        'a.ts': `fetch(process.env.PATH + '/x');`,
      });
      expect(random).not.toHaveBeenCalled();
      expect(now).not.toHaveBeenCalled();
    } finally {
      random.mockRestore();
      now.mockRestore();
    }
  });
});
