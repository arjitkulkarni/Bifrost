import type { Shape } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { compareTypes } from '../../src/contracts/compatibility';
import { followPath } from '../../src/contracts/readPath';
import { viewOf } from '../../src/contracts/shapeView';
import { arr, lit, nil, num, obj, str, union, unknown } from '../graph/builders';

const state = (shape: Shape | undefined, path: string) => followPath(shape, path.split('.')).state;

describe('followPath', () => {
  it('looks through lists and nullable parents', () => {
    expect(state(arr(arr(obj({ a: str }))), 'a')).toBe('present');
    expect(state(obj({ u: union(obj({ a: str }), nil) }), 'u.a')).toBe('present');
    expect(state(obj({ u: nil }), 'u.a')).toBe('missing');
  });

  it('is optional when another variant or another kind can stand there', () => {
    expect(state(union(obj({ a: str }), obj({})), 'a')).toBe('optional');
    expect(state(obj({ u: union(obj({ a: str }), str) }), 'u.a')).toBe('optional');
    expect(state(obj({ 'u?': obj({ a: str }) }), 'u.a')).toBe('optional');
  });

  it('is unknown only where the shape gives no answer', () => {
    expect(state(undefined, 'a')).toBe('unknown');
    expect(state(obj({ u: unknown }), 'u.a')).toBe('unknown');
    expect(state(obj({ u: unknown }), 'v')).toBe('missing');
    expect(state(union(obj({ a: str }), unknown), 'b')).toBe('unknown');
  });

  it('never finds inherited properties', () => {
    const plain: Shape = { kind: 'object', properties: { a: { shape: str, optional: false } } };
    for (const name of ['constructor', 'toString', '__proto__', 'hasOwnProperty']) {
      expect(state(plain, name)).toBe('missing');
    }
  });
});

describe('compareTypes', () => {
  const compare = (a: Shape, b: Shape) => compareTypes(viewOf([a]), viewOf([b]));

  it.each([
    ['compatible', union(str, nil), str],
    ['compatible', str, lit('a')],
    ['compatible', arr(str), arr(str)],
    ['incompatible', str, num],
    ['incompatible', str, nil],
    ['incompatible', arr(str), str],
    ['incompatible', arr(str), arr(num)],
    ['nullable', str, union(str, nil)],
    ['widened', str, union(str, num)],
    ['widened', nil, str],
    ['new_values', lit('a'), str],
    ['new_values', union(lit('a'), lit('b')), union(lit('a'), lit('c'))],
    ['unknown', str, unknown],
    ['unknown', unknown, str],
  ] as const)('is %s', (expected, before, after) => {
    expect(compare(before, after)).toBe(expected);
  });
});
