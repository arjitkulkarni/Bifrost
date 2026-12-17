import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { consumer, endpoint, extract, readPaths } from './helpers';

/** Hostile code for the parts that follow values: long chains, recursion, names of Object.prototype. */

const LIMIT_MS = 8000;

function timed(files: FileMap) {
  const start = performance.now();
  const model = extract(files);
  expect(performance.now() - start).toBeLessThan(LIMIT_MS);
  return model;
}

const times = (n: number, text: (i: number) => string, separator = '\n') =>
  Array.from({ length: n }, (_, i) => text(i)).join(separator);

const LOAD = `const u = await (await fetch('/api/x')).json();\n`;
const ROUTE = (body: string) => `import express from 'express';
const app = express();
app.get('/x', async (req, res) => { ${body} });`;

describe('chains that would exhaust the compiler', () => {
  it.each([
    ['&&', 1600],
    ['||', 1600],
    ['??', 1600],
  ])('survives %s between %i operands and says which file was left out', (operator, n) => {
    const model = timed({
      'src/long.ts': `${LOAD}const x = ${times(n, (i) => `u.f${i}`, ` ${operator} `)};\nexport {};`,
      'src/ok.ts': `${LOAD}console.log(u.name);\nexport {};`,
    });
    expect(model.consumers.map((c) => c.file)).toEqual(['src/ok.ts']);
    expect(model.diagnostics.find((d) => d.code === 'parse_error')?.location?.file).toBe(
      'src/long.ts',
    );
  });

  it('still reads conditions of an unusual length', () => {
    const model = timed({
      'src/a.ts': `${LOAD}if (${times(120, (i) => `u.f${i}`, ' && ')}) console.log(u.name);\nexport {};`,
    });
    expect(readPaths(consumer(model, 'GET /api/x'))).toHaveLength(121);
  });

  it('follows a value through very many names, and gives up on one call instead of all', () => {
    const model = timed({
      'src/a.ts': `const v0 = await (await fetch('/api/x')).json();
${times(3000, (i) => `const v${i + 1} = v${i};`)}
console.log(v3000.name);\nexport {};`,
      'src/app.ts': ROUTE('res.json({ ok: true });'),
    });
    expect(readPaths(consumer(model, 'GET /api/x'))).toEqual(['name']);
    expect(endpoint(model, 'GET /x').response?.kind).toBe('object');
  });

  it('keeps a comma list of reads affordable', () => {
    timed({ 'src/a.ts': `${LOAD}${times(1000, (i) => `u.f${i}`, ', ')};\nexport {};` });
  });

  it.each([
    ['in one variable', `${times(2100, (i) => `console.log(u.f${i});`)}`],
    ['in parts', `${times(1100, (i) => `const { a${i}, b${i} } = u; log(a${i}, b${i});`)}`],
  ])('says so when there are more reads than it lists (%s)', (_name, body) => {
    const model = timed({ 'src/a.ts': `${LOAD}${body}\nexport {};` });
    const call = consumer(model, 'GET /api/x');
    expect(call.reads).toHaveLength(2000);
    expect(call.untraced).toEqual([[]]);
    expect(model.diagnostics.map((d) => d.code)).toContain('unknown_consumer_type');
  });

  it('does not take some of very many alternatives for all of them', () => {
    const model = timed({
      'src/app.ts': `${times(30, (i) => `const h${i} = (r: any) => ({ a${i % 2 ? '' : i}: r.a });`)}
const pick = (k: string): any => { ${times(30, (i) => `if (k === '${i}') return h${i};`)} return h0; };
${ROUTE('res.json(pick(String(req.query.k))(req.body));')}`,
    });
    expect(endpoint(model, 'GET /x').response?.kind).toBe('unknown');
  });

  it('turns a type that grows without end into a gap of one request', () => {
    const model = timed({
      'src/a.ts': `type Grow<T extends any[], N> = T['length'] extends N ? T : Grow<[...T, ...T], N>;
const u: Grow<[1], 100000000> = await (await fetch('/api/x')).json();
console.log(u);\nexport {};`,
      'src/b.ts': `const b = await (await fetch('/api/y')).json(); console.log(b.name);\nexport {};`,
    });
    expect(consumer(model, 'GET /api/x').untraced).toEqual([[]]);
    expect(readPaths(consumer(model, 'GET /api/y'))).toEqual(['name']);
    expect(model.diagnostics.map((d) => d.code)).toContain('unknown_consumer_type');
  });
});

describe('recursion', () => {
  it('terminates when helpers that change an object call each other', () => {
    const model = timed({
      'src/app.ts': `${ROUTE('const u = { x: 1, y: 2, self: null as any }; a(u, 3); u.self = u; res.json(u);')}
function a(u: any, n: number) { delete u.x; b(u, n - 1); b(u, n - 2); }
function b(u: any, n: number) { if (n) a(u, n); a(u.self, n); }`,
    });
    expect(endpoint(model, 'GET /x')).toBeDefined();
  });

  it('terminates on components, schemas and interceptors that contain themselves', () => {
    const model = timed({
      'src/tree.tsx': `import { useEffect, useState } from 'react';
function Tree({ node, ...rest }: any) { return <div>{node.name}{node.children.map((c: any) => <Tree node={c} {...rest} />)}<Leaf {...rest} node={node} /></div>; }
function Leaf(p: any) { return p.depth ? <Tree {...p} /> : <b>{p.node.id}</b>; }
export function App() { const [t, setT] = useState(null); useEffect(() => { fetch('/api/x').then((r) => r.json()).then(setT); }, []); return <Tree node={t} depth={3} />; }`,
      'src/schema.ts': `import { z } from 'zod';
const A = z.object({ id: z.string(), b: z.lazy(() => B) });
const B = z.object({ a: A, b: z.lazy(() => B) }).merge(A).extend({ c: A });
const C = C.extend({ x: z.string() });
export const load = async () => [A.parse(await (await fetch('/api/y')).json()), C.parse(await (await fetch('/api/z')).json())];`,
      'src/http.ts': `import axios from 'axios';
const http = axios.create();
const f = (r) => g(r);
const g = (r) => f(r);
http.interceptors.response.use(f);
http.interceptors.response.use(http.interceptors.response.use);
export const load = async () => (await http.get('/api/w')).data.name;`,
    });
    expect(readPaths(consumer(model, 'GET /api/x'))).toEqual(
      expect.arrayContaining(['children', 'id', 'name']),
    );
    expect(readPaths(consumer(model, 'GET /api/y'))).toContain('id');
    expect(consumer(model, 'GET /api/w').reads).toEqual([]);
  });
});

describe('names of Object.prototype', () => {
  it('are fields like any other when they are read, tested or left out', () => {
    const model = extract({
      'src/a.ts': `${LOAD}const { __proto__: p, constructor: c = u.toString, ...rest } = u;
if ('hasOwnProperty' in u) console.log(u.valueOf ?? u['__proto__'], p, c, rest.constructor, rest.name);
export {};`,
    });
    const call = consumer(model, 'GET /api/x');
    expect(readPaths(call)).toEqual(expect.arrayContaining(['__proto__', 'constructor', 'name']));
    expect(call.fallbacks?.length).toBeGreaterThan(0);
    expect(Object.keys(Object.prototype)).toEqual([]);
  });

  it('are fields like any other when an object is changed', () => {
    const model = extract({
      'src/app.js': ROUTE(
        "const u = { id: 1, constructor: 2 }; u['__proto__'] = { polluted: 1 }; delete u.constructor; delete u.hasOwnProperty; Object.assign(u, { toString: 'x' }); res.json(u);",
      ),
    });
    const properties = endpoint(model, 'GET /x').response?.properties ?? {};
    expect(Object.keys(properties)).not.toContain('constructor');
    expect(Object.keys(properties)).toEqual(expect.arrayContaining(['id', 'toString']));
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });
});

describe('determinism of what was learned about the use', () => {
  it('gives deep-equal results for equal inputs, whatever the order of the files', () => {
    const files: FileMap = {
      'src/api.ts': `export const load = async (id) => { const r = await fetch('/api/x/' + id); const b = await r.json(); if (!r.ok) throw new Error(b.message ?? b.error); return b; };`,
      'src/a.ts': `import { load } from './api'; export const a = async () => { const u = await load(1); return u.full ?? u.name; };`,
      'src/b.ts': `import { load } from './api'; import { send } from 'x'; export const b = async () => { const u = await load(2); send(u.address); return u['na' + 'me'] ?? u.email; };`,
    };
    const reversed = Object.fromEntries(Object.entries(files).reverse());
    expect(extract(reversed)).toEqual(extract(files));
    expect(JSON.stringify(extract(files))).toBe(JSON.stringify(extract(files)));
  });
});
