import { describe, expect, it } from 'vitest';
import { toPlainJson } from '../../src/util/plainJson';

describe('toPlainJson', () => {
  it('drops undefined properties and keeps the place of undefined list items', () => {
    expect(toPlainJson({ a: undefined, b: [1, undefined, 3], c: null })).toStrictEqual({
      b: [1, null, 3],
      c: null,
    });
  });

  it('copies deeply and leaves the original alone', () => {
    const original = { list: [{ name: 'a' }] };
    const copy = toPlainJson(original);
    copy.list[0]!.name = 'b';
    expect(original.list[0]!.name).toBe('a');
  });

  it('renames keys that MongoDB would read as operators', () => {
    expect(toPlainJson({ $set: { $where: 1 }, price$: 2 })).toStrictEqual({
      _$set: { _$where: 1 },
      price$: 2,
    });
  });

  it('keeps __proto__ as a plain key instead of changing the prototype', () => {
    const hostile = JSON.parse('{"__proto__": {"polluted": true}, "constructor": "x"}') as object;
    const copy = toPlainJson(hostile);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.keys(copy)).toEqual(['__proto__', 'constructor']);
    expect('polluted' in copy).toBe(false);
  });

  it('turns objects without a prototype into ordinary ones', () => {
    const bare = Object.assign(Object.create(null) as object, { a: 1 });
    expect(toPlainJson(bare)).toStrictEqual({ a: 1 });
  });

  it('writes numbers the way JSON does', () => {
    expect(toPlainJson([NaN, Infinity, 1.5])).toEqual([null, null, 1.5]);
    expect(Object.is(toPlainJson([-0])[0], 0)).toBe(true);
  });

  it('refuses collections, which JSON would silently empty', () => {
    expect(() => toPlainJson({ a: new Map([['x', 1]]) })).toThrow(TypeError);
    expect(() => toPlainJson([new Set(['x'])])).toThrow(TypeError);
  });

  it('cuts values that are nested deeper than the database allows', () => {
    let deep: unknown = 'end';
    for (let i = 0; i < 5000; i++) deep = { deep };
    const text = JSON.stringify(toPlainJson(deep));
    expect(text).toContain('…');
    expect(text.split('deep').length).toBeLessThan(100);
  });
});
