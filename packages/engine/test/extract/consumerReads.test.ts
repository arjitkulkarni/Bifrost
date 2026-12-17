import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { consumer, extract, lineOf, readPaths, readsOf, structure } from './helpers';

/**
 * Which response fields consumer code reads, and where. A missed read hides a break; an invented
 * one blocks a release for nothing, so both directions are tested.
 */

/** Top-level `await` only exists in modules. */
const MODULE = '\nexport {};';

const reads = (code: string, file = 'src/a.ts', more: FileMap = {}): string[] =>
  readPaths(consumer(extract({ [file]: code + MODULE, ...more }), 'GET /api/x'));

describe('reads near the call', () => {
  it.each([
    [
      'await and member access',
      `const r = await fetch('/api/x'); const d = await r.json(); log(d.name, d.address.city);`,
      ['address', 'address.city', 'name'],
    ],
    ['inline await', `const name = (await (await fetch('/api/x')).json()).name;`, ['name']],
    [
      'promise chain',
      `fetch('/api/x').then((r) => r.json()).then((d) => { log(d.name); });`,
      ['name'],
    ],
    [
      'chained with a block body',
      `fetch('/api/x').then(function (r) { return r.json(); }).then((d) => d.a.b);`,
      ['a', 'a.b'],
    ],
    [
      'destructuring with renames and defaults',
      `const { name: label, address: { city }, age = 3 } = await (await fetch('/api/x')).json();`,
      ['address', 'address.city', 'age', 'name'],
    ],
    [
      'destructured callback parameter',
      `fetch('/api/x').then((r) => r.json()).then(({ name, tags: [first] }) => log(name, first));`,
      ['name', 'tags'],
    ],
    [
      'bracket access and optional chaining',
      `const d = await (await fetch('/api/x')).json(); log(d?.['full name'], d!.a?.b);`,
      ['a', 'a.b', 'full name'],
    ],
    [
      'later destructuring',
      `const d = await (await fetch('/api/x')).json(); const { name } = d; const { b } = d.a;`,
      ['a', 'a.b', 'name'],
    ],
    [
      'assignment to an earlier variable',
      `let d; d = await (await fetch('/api/x')).json(); log(d.name);`,
      ['name'],
    ],
    [
      'template and condition',
      "const d = await (await fetch('/api/x')).json(); if (d.active) log(`${d.name}`);",
      ['active', 'name'],
    ],
  ])('%s', (_name, code, expected) => {
    expect(reads(`declare function log(...a: unknown[]): void;\n${code}`)).toEqual(expected);
  });

  it('treats arrays as transparent', () => {
    expect(
      reads(`
const d = await (await fetch('/api/x')).json();
d.items.map((i) => i.id);
d.items.filter(({ active }) => active).forEach((i) => console.log(i.owner.name));
for (const item of d.items) console.log(item.label);
const first = d.items[0];
console.log(first.title, d.items.length, d.items.find((i) => i.key === 1)?.value);
const sorted = [...d.items].sort((a, b) => a.rank - b.rank);
console.log(sorted[0].last, d.items.reduce((sum, i) => sum + i.price, 0));`),
    ).toEqual([
      'items',
      'items.active',
      'items.id',
      'items.key',
      'items.label',
      'items.last',
      'items.owner',
      'items.owner.name',
      'items.price',
      'items.rank',
      'items.title',
      'items.value',
    ]);
  });

  it('does not report writes, response metadata, methods of primitives or other objects', () => {
    expect(
      reads(`
const r = await fetch('/api/x');
console.log(r.status, r.ok, r.headers.get('x'));
const d = await r.json();
d.cached = true;
console.log(d.name.toUpperCase().length, d.name.trim());
const other = { secret: 1 };
console.log(other.secret);`),
    ).toEqual(['name']);
  });

  it('excludes what is only read from an error body', () => {
    expect(
      reads(`
const r = await fetch('/api/x');
const d = await r.json();
if (!r.ok) throw new Error(d.message);
console.log(d.name);`),
    ).toEqual(['name']);
  });

  it('gives each read its own exact position', () => {
    const code = `const r = await fetch('/api/x');
const user = await r.json();
console.log(user.name,
  user.name);`;
    const call = consumer(extract({ 'src/a.ts': code + MODULE }), 'GET /api/x');
    expect(call.reads.map((r) => [r.path.join('.'), r.location.line, r.location.column])).toEqual([
      ['name', 3, 18],
      ['name', 4, 8],
    ]);
    expect(call.location).toMatchObject({ file: 'src/a.ts', line: 1 });
  });
});

describe('axios', () => {
  it.each([
    [`const res = await axios.get('/api/x'); console.log(res.data.name, res.status);`, ['name']],
    [`const { data } = await axios.get('/api/x'); console.log(data.name);`, ['name']],
    [`const { data: { name } } = await axios.get('/api/x');`, ['name']],
    [`const { data: user } = await axios.get('/api/x'); console.log(user.a.b);`, ['a', 'a.b']],
    [`axios.get('/api/x').then((res) => res.data).then((u) => u.name);`, ['name']],
    [
      `axios.get('/api/x').then(({ data }) => console.log(data.name)).catch((e) => console.log(e.response.data.message));`,
      ['name'],
    ],
  ])('%s', (code, expected) => {
    expect(reads(`import axios from 'axios';\n${code}`)).toEqual(expected);
  });

  it('takes the generic argument as the expected type', () => {
    const model = extract({
      'src/a.ts': `import axios from 'axios';\ninterface User { id: string; nick?: string }\nconst { data } = await axios.get<User>('/api/x');\nconsole.log(data.id);`,
    });
    expect(consumer(model, 'GET /api/x')).toMatchObject({ expectedTypeName: 'User' });
    expect(structure(consumer(model, 'GET /api/x').expected)).toEqual({
      id: 'string',
      'nick?': 'string',
    });
  });
});

describe('reads in other files', () => {
  const api = `export interface User { id: string; name: string; email: string; address: { city: string } }
export async function getUser(id: string): Promise<User> {
  const res = await fetch('/api/x');
  if (!res.ok) throw new Error('failed');
  return res.json();
}`;

  it('follows the returned value into callers', () => {
    const page = `import { getUser } from './api';
export async function show(id: string) {
  const user = await getUser(id);
  return user.name + user.address.city;
}`;
    const call = consumer(extract({ 'src/api.ts': api, 'src/page.ts': page }), 'GET /api/x');
    expect(readsOf(call)).toEqual([
      'address @ src/page.ts:4',
      'address.city @ src/page.ts:4',
      'name @ src/page.ts:4',
    ]);
    expect(call.file).toBe('src/api.ts');
    expect(call.expectedTypeName).toBe('User');
  });

  it('works without any types in JavaScript', () => {
    const call = consumer(
      extract({
        'src/api.js': `export const getUser = async (id) => { const { data } = await axios.get('/api/x'); return data; };\nimport axios from 'axios';`,
        'src/page.js': `import { getUser } from './api';
export const show = async () => { const user = await getUser(1); document.title = user.name; };`,
      }),
      'GET /api/x',
    );
    expect(readsOf(call)).toEqual(['name @ src/page.js:2']);
  });

  it('follows useQuery, select, props and child components', () => {
    const card = `import type { User } from './api';
export const Card = ({ user }: { user: User }) => <p>{user.email}</p>;`;
    const page = `import { useQuery } from '@tanstack/react-query';
import { getUser } from './api';
import { Card } from './Card';
export function Page({ id }: { id: string }) {
  const query = useQuery({ queryKey: ['u', id], queryFn: () => getUser(id) });
  const city = useQuery({ queryKey: ['c'], queryFn: () => getUser(id), select: (u) => u.address.city });
  if (query.isLoading || !query.data) return null;
  return <div title={query.data.name}><Card user={query.data} />{city.data}</div>;
}`;
    const call = consumer(
      extract({ 'src/api.ts': api, 'src/Card.tsx': card, 'src/Page.tsx': page }),
      'GET /api/x',
    );
    expect(readsOf(call)).toEqual([
      `address @ src/Page.tsx:${lineOf(page, 'u.address')}`,
      `address.city @ src/Page.tsx:${lineOf(page, 'u.address')}`,
      `email @ src/Card.tsx:${lineOf(card, 'user.email')}`,
      `name @ src/Page.tsx:${lineOf(page, 'query.data.name')}`,
    ]);
  });

  it('follows React state', () => {
    expect(
      reads(
        `import { useEffect, useState } from 'react';
export function Page() {
  const [user, setUser] = useState(null);
  const [items, setItems] = useState([]);
  useEffect(() => {
    fetch('/api/x').then((r) => r.json()).then((d) => { setUser(d.user); setItems(d.items); });
  }, []);
  return <ul title={user?.name}>{items.map((i) => <li key={i.id}>{i.label}</li>)}</ul>;
}`,
        'src/Page.jsx',
      ),
    ).toEqual(['items', 'items.id', 'items.label', 'user', 'user.name']);
  });

  it('finds reads of the declared type where the value cannot be traced', () => {
    const call = consumer(
      extract({
        'src/api.ts': api,
        'src/store.ts': `import { create } from 'zustand';
import { getUser, type User } from './api';
export const useStore = create((set) => ({ load: async () => set({ user: await getUser('1') }) }));
export const label = (user: User) => user.email;`,
      }),
      'GET /api/x',
    );
    expect(readsOf(call)).toEqual(['email @ src/store.ts:4']);
  });

  it('does not attribute reads of one endpoint to another', () => {
    const model = extract({
      'src/api.ts': `export const a = async () => (await fetch('/api/a')).json();
export const b = async () => (await fetch('/api/b')).json();`,
      'src/use.ts': `import { a, b } from './api';
const x = await a(); console.log(x.fromA);
const y = await b(); console.log(y.fromB);`,
    });
    expect(readPaths(consumer(model, 'GET /api/a'))).toEqual(['fromA']);
    expect(readPaths(consumer(model, 'GET /api/b'))).toEqual(['fromB']);
  });

  it('keeps the calls through one generic wrapper apart', () => {
    const model = extract({
      'src/http.ts': `export async function get(path) { const r = await fetch(path); return r.json(); }`,
      'src/use.ts': `import { get } from './http';
const a = await get('/api/a'); console.log(a.one);
const b = await get('/api/b'); console.log(b.two);`,
    });
    expect(readPaths(consumer(model, 'GET /api/a'))).toEqual(['one']);
    expect(readPaths(consumer(model, 'GET /api/b'))).toEqual(['two']);
  });
});

describe('expected types', () => {
  it.each([
    ['assertion', `const user = (await (await fetch('/api/x')).json()) as User;`],
    ['annotation', `const user: User = await (await fetch('/api/x')).json();`],
    [
      'return annotation',
      `export async function load(): Promise<User> { return (await fetch('/api/x')).json(); }`,
    ],
    [
      'zod schema',
      `import { z } from 'zod';
const schema = z.object({ id: z.string() });
const user = schema.parse(await (await fetch('/api/x')).json()) as User;`,
    ],
  ])('%s', (_name, code) => {
    const call = consumer(
      extract({ 'src/a.ts': `interface User { id: string }\n${code}${MODULE}` }),
      'GET /api/x',
    );
    expect(call.expectedTypeName).toBe('User');
    expect(structure(call.expected)).toEqual({ id: 'string' });
  });

  it('has no expectation when nothing is declared', () => {
    const call = consumer(
      extract({
        'src/a.ts': `const d = await (await fetch('/api/x')).json(); console.log(d.a);${MODULE}`,
      }),
      'GET /api/x',
    );
    expect(call.expected).toBeUndefined();
    expect(call.expectedTypeName).toBeUndefined();
  });
});
