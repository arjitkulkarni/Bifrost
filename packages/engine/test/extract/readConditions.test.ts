import { describe, expect, it } from 'vitest';
import type { ConsumerCall } from '../../src/types';
import { consumer, extract } from './helpers';

/**
 * Not every read needs its field: a fallback copes without it, an error branch never sees the
 * successful response. And not every need is a read: some code cannot be followed.
 */

const call = (body: string, more: Record<string, string> = {}): ConsumerCall =>
  consumer(
    extract({
      'src/a.ts': `export async function f(id) {
  const res = await fetch('/api/x');
  const d = await res.json();
  ${body}
}`,
      ...more,
    }),
    'GET /api/x',
  );

const fallbacks = (body: string): Record<string, string[]> =>
  Object.fromEntries(
    (call(body).fallbacks ?? []).map((f) => [
      f.path.join('.'),
      f.alternatives.map((a) => a.join('.')).sort(),
    ]),
  );

describe('reads that the code can do without', () => {
  it.each([
    ['nullish', 'return d.b ?? d.a;', { a: ['b'], b: ['a'] }],
    ['or with a fixed text', "return d.a || 'none';", { a: [] }],
    ['default', "const { a = 'none' } = d; return a;", { a: [] }],
    ['default from the other field', 'const { a, b = a } = d; return b;', { a: ['b'], b: ['a'] }],
    ['ternary over the field', 'return d.b ? d.b : d.a;', { a: ['b'], b: ['a'] }],
    ['in', "return 'b' in d ? d.b : d.a;", { a: ['b'], b: ['a'] }],
    ['undefined', 'return d.b !== undefined ? d.b : d.a;', { a: ['b'], b: ['a'] }],
    ['early return', 'if (d.b) return d.b;\n  return d.a;', { a: ['b'], b: ['a'] }],
    ['guard', 'return d.a && d.a.length;', { a: [] }],
    ['optional chain', 'return d.a?.trim();', { a: [] }],
  ])('%s', (_name, body, expected) => {
    expect(fallbacks(body)).toEqual(expected);
  });

  it.each([
    ['a plain read', 'return d.a;'],
    ['one careless use of a variable', "const { a } = d; log(a ?? ''); return a.trim();"],
  ])('does not count %s', (_name, body) => {
    expect(call(body).fallbacks).toBeUndefined();
  });

  it('does not let a flag stand in for the fields that it chooses between', () => {
    const found = fallbacks('if (d.gone) return null;\n  return d.active ? d.name : d.reason;');
    // Without `active` everybody would see the reason, so it is merely tested, not replaced.
    expect(found).toEqual({ gone: [], active: [] });
    expect(fallbacks("return d.plan === 'paid' ? d.price : d.quota;")).toEqual({ plan: [] });
  });
});

describe('reads that concern failed requests', () => {
  const failures = (body: string) =>
    (call(body).failureReads ?? []).map(({ path, flag, isHttpError }) => ({
      path: path.join('.'),
      ...(flag ? { flag: flag.join('.') } : {}),
      ...(isHttpError ? { isHttpError } : {}),
    }));

  it.each([
    ['if (!res.ok) throw new Error(d.message);', 'message'],
    ['if (res.status >= 400) return d.error.text;', 'error.text'],
    ['return res.status === 200 ? d.name : d.reason;', 'reason'],
    ['if (res.ok) return d.name;\n  return show(d.problem);', 'problem'],
  ])('%s', (body, path) => {
    const found = failures(body);
    expect(found).toContainEqual({ path, isHttpError: true });
    expect(call(body).reads.map((r) => r.path.join('.'))).not.toContain(path);
  });

  it('follows an error body on its own, without losing track of the good one', () => {
    const { reads, failureReads, untraced } = consumer(
      extract({
        'src/a.ts': `import { report } from 'some-package';
export async function f() {
  const res = await fetch('/api/x');
  if (!res.ok) { const problem = await res.json(); report(problem); throw new Error(problem.title); }
  return (await res.json()).name;
}`,
      }),
      'GET /api/x',
    );
    expect(reads.map((r) => r.path)).toEqual([['name']]);
    expect(failureReads?.map((r) => r.path)).toEqual([['title']]);
    expect(untraced ?? []).not.toContainEqual([]);
  });

  it('names the flag when the body itself reports the failure', () => {
    expect(failures('if (!d.success) return d.reason;\n  return d.items;')).toEqual([
      { path: 'reason', flag: 'success' },
    ]);
    expect(failures('return d.job.error ? d.job.error.text : d.job.name;')).toContainEqual({
      path: 'job.error.text',
      flag: 'job.error',
    });
  });

  it('does not mistake the state of a thing for the state of the request', () => {
    const { reads } = call("if (d.status === 'paid') return d.total;\n  return d.due;");
    expect(reads.map((r) => r.path.join('.')).sort()).toEqual(['due', 'status', 'total']);
  });
});

describe('parts of the response that cannot be followed', () => {
  it.each([
    ['a computed name', 'return d.address[id];', [['address']]],
    ['a constructor from a package', 'return new Person(d.owner);', [['owner']]],
    ['a function from a package', 'return convert(d);', [[]]],
    ['text taken apart by a package', 'return convert(JSON.stringify(d));', [[]]],
    ['a class field', 'this.user = d.user;', [['user']]],
  ])('%s', (_name, body, untraced) => {
    const found = consumer(
      extract({
        'src/a.ts': `import { convert, Person } from 'some-package';
export async function f(this: any, id: string) { const d = await (await fetch('/api/x')).json(); ${body} }`,
      }),
      'GET /api/x',
    ).untraced;
    for (const path of untraced) expect(found).toContainEqual(path);
  });

  it.each([
    ['printing', 'console.log(d);'],
    ['a list method', 'for (const x of d.items) log(x.id);'],
    ['a test', 'if (!d) return; if (typeof d.a === "string") return 1;'],
    ['discarding', 'return void d;'],
  ])('%s hides nothing', (_name, body) => {
    expect(call(body).untraced ?? []).not.toContainEqual([]);
  });
});

describe('reads that are known by a shared type only', () => {
  const model = extract({
    'src/types.ts': `export interface Item { id: string; title: string; text: string }`,
    'src/api.ts': `import type { Item } from './types';
const get = <T>(url: string): Promise<T> => fetch(url).then((r) => r.json());
export const all = () => get<Item[]>('/api/items');
export const one = (id: string) => get<Item>('/api/items/' + id);`,
    'src/use.ts': `import { all, one } from './api';
export const titles = async () => (await all()).map((i) => i.title);
export const text = async (id: string) => (await one(id)).text;`,
  });

  it('are marked, because another request with the same type was seen there', () => {
    const list = consumer(model, 'GET /api/items');
    expect(list.reads.map((r) => r.path.join('.')).sort()).toEqual(['text', 'title']);
    expect(list.sharedReads?.map((r) => r.path.join('.'))).toEqual(['text']);
    const single = consumer(model, 'GET /api/items/:param');
    expect(single.sharedReads?.map((r) => r.path.join('.'))).toEqual(['title']);
  });
});

describe('declared types', () => {
  it('takes the type that a query hook states for a fetcher without one', () => {
    const { expected } = consumer(
      extract({
        'src/a.ts': `import useSWR from 'swr';
interface Row { id: string; name: string }
const fetcher = (url: string) => fetch(url).then((r) => r.json());
export const useRows = () => useSWR<Row[]>('/api/x', fetcher);`,
      }),
      'GET /api/x',
    );
    expect(expected?.kind).toBe('array');
    expect(Object.keys(expected?.element?.properties ?? {})).toEqual(['id', 'name']);
  });

  it('counts the fields that a schema insists on, with the place where it says so', () => {
    const { reads } = consumer(
      extract({
        'src/a.ts': `import { z } from 'zod';
const Address = z.object({ city: z.string(), zip: z.string().optional() });
const User = z.object({
  id: z.string(),
  nick: z.string().nullish(),
  address: Address,
});
export const load = async () => User.parse(await (await fetch('/api/x')).json());`,
      }),
      'GET /api/x',
    );
    expect(reads.map((r) => `${r.path.join('.')}:${r.location.line}`).sort()).toEqual([
      'address.city:2',
      'address:6',
      'id:4',
    ]);
  });
});
