import { shapeToString, type Shape } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { diffEndpointContracts } from '../../src/contracts';
import { diffShapes } from '../../src/contracts/diffShapes';
import { describeShape } from '../../src/contracts/shapeView';
import {
  API,
  arr,
  bool,
  endpoint,
  lit,
  nil,
  num,
  obj,
  repo,
  ROUTES,
  SERVICE,
  shuffledModels,
  str,
  union,
  unknown,
  USER_ROUTE,
} from '../graph/builders';

const users = (response: Shape | undefined, route = USER_ROUTE) =>
  repo(API, { endpoints: [endpoint(route, `${ROUTES}:3`, response ? { response } : {})] });
const diff = (a: Shape | undefined, b: Shape | undefined) => {
  const { removedFields, addedFields, typeChanges, possibleRenames } = diffShapes(a, b);
  return {
    removed: removedFields,
    added: addedFields,
    types: typeChanges.map((t) => `${t.field}: ${t.from} → ${t.to} (${t.effect})`),
    renames: possibleRenames.map((r) => `${r.from} → ${r.to}`),
  };
};
const none = { removed: [], added: [], types: [], renames: [] };

describe('diffEndpointContracts', () => {
  it('reports a renamed field as removed, added and a possible rename', () => {
    const [change, ...rest] = diffEndpointContracts(
      [users(obj({ id: str, name: str }))],
      [users(obj({ id: str, fullName: str }))],
    );
    expect(rest).toEqual([]);
    expect(change).toEqual({
      endpointKey: `${API} ${USER_ROUTE}`,
      repoKey: API,
      method: 'GET',
      path: '/api/users/:param',
      change: 'modified',
      removedFields: ['name'],
      addedFields: ['fullName'],
      typeChanges: [],
      possibleRenames: [{ from: 'name', to: 'fullName' }],
      location: { repoKey: API, file: ROUTES, line: 3 },
    });
  });

  it('reports added and removed endpoints, and nothing for equal ones', () => {
    const changes = diffEndpointContracts([users(str, 'GET /a')], [users(str, 'GET /b')]);
    expect(changes.map((c) => [c.change, c.path])).toEqual([
      ['removed', '/a'],
      ['added', '/b'],
    ]);
    expect(diffEndpointContracts([users(str)], [users(str)])).toEqual([]);
    expect(diffEndpointContracts([], [])).toEqual([]);
  });

  it('reports a response that can no longer be determined, and one that now can', () => {
    const shape = obj({ id: str });
    const lost = diffEndpointContracts([users(shape)], [users(undefined)]);
    expect(lost[0]).toMatchObject({
      removedFields: [],
      typeChanges: [{ field: '(root)', from: '{ id: string }', to: 'unknown' }],
    });
    expect(
      diffEndpointContracts([users(undefined)], [users(shape)])[0]?.typeChanges[0],
    ).toMatchObject({ from: 'unknown' });
    expect(diffEndpointContracts([users(undefined)], [users(undefined)])).toEqual([]);
  });

  it('merges a route that is registered twice and stays independent of order', () => {
    const twice = (a: Shape, b: Shape) =>
      repo(API, {
        endpoints: [
          endpoint('GET /h', 'src/a.ts:1', { response: a }),
          endpoint('GET /h', 'src/b.ts:1', { response: b }),
        ],
      });
    const base = [twice(obj({ ok: bool }), obj({ ok: bool, up: num }))];
    const head = [twice(obj({ ok: bool }), obj({ ok: bool }))];
    expect(diffEndpointContracts(base, head)[0]).toMatchObject({
      removedFields: ['up'],
      typeChanges: [],
    });
    const expected = diffEndpointContracts(base, head);
    for (let seed = 1; seed < 10; seed += 1) {
      expect(diffEndpointContracts(shuffledModels(base, seed), shuffledModels(head, seed))).toEqual(
        expected,
      );
    }
  });
});

describe('diffShapes', () => {
  it('writes nested and array fields as dot paths', () => {
    const before = obj({
      items: arr(obj({ id: str, owner: obj({ name: str, mail: str }) })),
      total: num,
    });
    const after = obj({
      items: arr(obj({ id: str, owner: obj({ mail: str }) })),
      total: num,
      next: str,
    });
    expect(diff(before, after)).toEqual({
      ...none,
      removed: ['items.owner.name'],
      added: ['next'],
    });
  });

  it('distinguishes additions that may break a reader from harmless narrowing', () => {
    expect(diff(obj({ a: str }), obj({ a: num })).types).toEqual([
      'a: string → number (may_break)',
    ]);
    expect(diff(obj({ a: str }), obj({ a: union(str, nil) })).types).toEqual([
      'a: string → string | null (may_break)',
    ]);
    expect(diff(obj({ a: union(str, nil) }), obj({ a: str })).types).toEqual([
      'a: string | null → string (compatible)',
    ]);
    expect(diff(obj({ a: str }), obj({ 'a?': str })).types).toEqual([
      'a: string → string | undefined (may_break)',
    ]);
    expect(diff(obj({ 'a?': str }), obj({ a: str })).types).toEqual([
      'a: string | undefined → string (compatible)',
    ]);
    expect(
      diff(obj({ p: union(lit('free'), lit('pro')) }), obj({ p: lit('pro') })).types[0],
    ).toContain('(compatible)');
    expect(
      diff(obj({ p: lit('free') }), obj({ p: union(lit('free'), lit('pro')) })).types[0],
    ).toContain('(may_break)');
  });

  it('reports a list that became an object, and changed list elements', () => {
    expect(diff(arr(obj({ a: str })), obj({ items: arr(obj({ a: str })) }))).toEqual({
      ...none,
      types: ['(root): { a: string }[] → { items: { a: string }[] } (may_break)'],
    });
    expect(diff(obj({ tags: arr(str) }), obj({ tags: arr(num) })).types).toEqual([
      'tags: string[] → number[] (may_break)',
    ]);
  });

  it('ignores order, type names and the way a union is written', () => {
    const a: Shape = { ...obj({ x: union(str, union(nil, num)), y: bool }), typeName: 'A' };
    const b: Shape = {
      ...obj({ y: union(lit(true), lit(false)), x: union(num, nil, str) }),
      typeName: 'B',
    };
    expect(diff(a, b)).toEqual(none);
  });

  it('treats a field that only some variants have as optional', () => {
    const before = union(obj({ kind: lit('a'), x: str }), obj({ kind: lit('b'), x: str }));
    const after = union(obj({ kind: lit('a'), x: str }), obj({ kind: lit('b') }));
    expect(diff(before, after)).toEqual({
      ...none,
      types: ['x: string → string | undefined (may_break)'],
    });
  });

  it('claims nothing about parts that are unknown', () => {
    expect(diff(obj({ a: unknown }), obj({ a: unknown }))).toEqual(none);
    expect(diff(obj({ a: obj({ b: str }) }), obj({ a: unknown })).types).toEqual([
      'a: { b: string } → unknown (undetermined)',
    ]);
    expect(diff(union(obj({ a: str }), unknown), obj({})).removed).toEqual([]);
  });

  it('suggests renames only when they are plausible', () => {
    const renames = (a: Record<string, Shape>, b: Record<string, Shape>) =>
      diff(obj(a), obj(b)).renames;
    expect(renames({ user_name: str }, { userName: str, label: str })).toEqual([
      'user_name → userName',
    ]);
    expect(renames({ name: str }, { age: num })).toEqual([]);
    expect(renames({ a: str }, { b: str })).toEqual(['a → b']);
    expect(renames({ a: str, b: str }, { x: str, y: str })).toEqual([]);
    expect(renames({ firstName: str, lastName: str }, { givenName: str, lastNames: str })).toEqual([
      'firstName → givenName',
      'lastName → lastNames',
    ]);
  });

  it('treats prototype names as ordinary fields', () => {
    const names = { constructor: str, __proto__x: str, toString: str };
    const evil = obj({ ...names, ['__proto__']: str });
    const result = diff(evil, obj({}));
    expect(result.removed).toContain('constructor');
    expect(result.removed).toContain('__proto__');
    expect(diff(obj({}), obj({ constructor: str })).added).toEqual(['constructor']);
  });

  it('finishes on cyclic, shared, deep and huge shapes', () => {
    const cyclic = obj({ id: str });
    cyclic.properties!.self = { shape: cyclic, optional: false };
    const loop: Shape = { kind: 'union', options: [] };
    loop.options!.push(loop, str);
    let shared: Shape = obj({ leaf: str });
    for (let i = 0; i < 40; i += 1) shared = obj({ l: shared, r: shared });
    let deep: Shape = str;
    for (let i = 0; i < 50_000; i += 1) deep = arr(deep);
    const huge: Shape = {
      kind: 'union',
      options: Array.from({ length: 200_000 }, (_, i) => lit(i)),
    };
    const start = performance.now();
    for (const shape of [cyclic, loop, shared, deep, huge]) {
      diffShapes(shape, { ...shape });
      diffShapes(obj({ a: shape }), obj({ a: { ...shape } }));
      diffShapes(shape, obj({ id: num }));
      expect(describeShape(shape).length).toBeLessThan(5_000);
    }
    expect(performance.now() - start).toBeLessThan(5_000);
  });
});

describe('describeShape', () => {
  it('equals shapeToString for ordinary shapes', () => {
    const shape = obj({ id: str, 'tags?': arr(str), state: union(lit('a'), nil) });
    expect(describeShape(shape)).toBe(shapeToString(shape));
  });
});
