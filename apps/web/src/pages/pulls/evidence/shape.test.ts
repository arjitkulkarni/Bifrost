import { describe, expect, it } from 'vitest';
import { compareShapes, foldLines, parseShape, withMissing, type ShapeLine } from './shape';

const USER = '{ id: string; name: string; plan: "free" | "pro" }';

/** "- items.name: string" for each line that is not the same on both sides. */
const changes = (lines: ShapeLine[] | null) =>
  lines
    ?.filter((l) => l.change !== 'same')
    .map(
      (l) =>
        `${l.change === 'removed' ? '-' : '+'} ${l.path}${l.optional ? '?' : ''}${l.isParent ? ` {}${l.type}` : `: ${l.type}`}`,
    );

describe('parseShape', () => {
  it('reads nested objects, lists, optional fields and unions', () => {
    expect(
      parseShape(`{ items: ${USER}[]; next?: string | null; owner: { id: number } | null }`),
    ).toEqual({
      type: '',
      fields: [
        {
          name: 'items',
          optional: false,
          type: '[]',
          fields: [
            { name: 'id', optional: false, type: 'string', fields: null },
            { name: 'name', optional: false, type: 'string', fields: null },
            { name: 'plan', optional: false, type: '"free" | "pro"', fields: null },
          ],
        },
        { name: 'next', optional: true, type: 'string | null', fields: null },
        {
          name: 'owner',
          optional: false,
          type: ' | null',
          fields: [{ name: 'id', optional: false, type: 'number', fields: null }],
        },
      ],
    });
  });

  it('does not split at separators that are part of a text', () => {
    const fields = parseShape(`{ sep: "; " | " | " | "}"; note: 'it\\'s {' }`)?.fields;
    expect(fields?.map((f) => [f.name, f.type])).toEqual([
      ['sep', '"; " | " | " | "}"'],
      ['note', "'it\\'s {'"],
    ]);
  });

  it('keeps anything that is not one object as plain text', () => {
    for (const text of ['string[]', 'unknown', '{ a: string } | { b: string }'])
      expect(parseShape(text)).toEqual({ type: text, fields: null });
  });

  it('gives up on a shape that was cut off', () => {
    expect(parseShape('{ id: string; address: { street: str…')).toBeNull();
    expect(parseShape('{ plan: "fr…')).toBeNull();
  });
});

describe('compareShapes', () => {
  it('puts the new name right below the old one and lists new fields last', () => {
    const lines = compareShapes(
      '{ id: string; name: string; age: number }',
      '{ id: string; email: string; fullName: string; age: string }',
      [{ from: 'name', to: 'fullName' }],
    );
    expect(changes(lines)).toEqual([
      '- name: string',
      '+ fullName: string',
      '- age: number',
      '+ age: string',
      '+ email: string',
    ]);
    expect(lines![0]).toMatchObject({ path: 'id', change: 'same' });
  });

  it('follows a change into a list, with the paths the check uses', () => {
    const lines = compareShapes(
      `{ items: ${USER}[] }`,
      `{ items: ${USER.replace('name', 'fullName')}[] }`,
      [{ from: 'items.name', to: 'items.fullName' }],
    );
    expect(changes(lines)).toEqual(['- items.name: string', '+ items.fullName: string']);
    expect(lines![0]).toMatchObject({ path: 'items', isParent: true, change: 'same', depth: 0 });
    expect(lines![1]).toMatchObject({ path: 'items.id', depth: 1 });
  });

  it('shows a value that became an object with all of its fields', () => {
    const lines = compareShapes(USER, USER.replace('"free" | "pro"', '{ id: string }'));
    expect(changes(lines)).toEqual(['- plan: "free" | "pro"', '+ plan {}', '+ plan.id: string']);
  });

  it('shows that a field became optional or may be null', () => {
    expect(changes(compareShapes('{ a: string }', '{ a?: string }'))).toEqual([
      '- a: string',
      '+ a?: string',
    ]);
    expect(changes(compareShapes('{ a: { b: string } }', '{ a: { b: string } | null }'))).toEqual([
      '- a {}',
      '+ a {} | null',
    ]);
  });

  it('has nothing to say when one side is not an object', () => {
    for (const after of ['unknown', 'endpoint removed', `${USER}[]`, '{ a: str…'])
      expect(compareShapes(USER, after)).toBeNull();
  });
});

describe('withMissing', () => {
  const lines = compareShapes(
    `{ items: ${USER}[]; next: string }`,
    `{ items: ${USER}[]; next: string }`,
  )!;

  it('puts a field that nobody returns where the caller looks for it', () => {
    const all = withMissing(lines, ['items.phone', 'items.name', 'total', 'owner.city']);
    expect(all.map((l) => l.path)).toEqual([
      'items',
      'items.id',
      'items.name',
      'items.plan',
      'items.phone',
      'next',
      'total',
      'owner.city',
    ]);
    expect(all.find((l) => l.path === 'items.phone')).toMatchObject({
      name: 'phone',
      depth: 1,
      change: 'missing',
    });
    // Its parent is not part of the response either, so the whole path is needed to understand it.
    expect(all.at(-1)).toMatchObject({ name: 'owner.city', depth: 0 });
  });
});

describe('foldLines', () => {
  const shape = (names: string[]) => `{ ${names.map((n) => `${n}: string`).join('; ')} }`;

  it('folds long runs of unchanged fields and keeps what surrounds a change', () => {
    const before = `{ a: string; b: string; c: string; d: string; e: string; f: ${shape(['x', 'y'])}; g: string }`;
    const after = before.replace('y: string', 'y: number');
    const groups = foldLines(compareShapes(before, after)!);
    expect(groups.map((g) => [g.folded, g.lines.map((l) => l.name).join()])).toEqual([
      [true, 'a,b,c,d,e'],
      [false, 'f,x,y,y,g'],
    ]);
  });

  it('leaves a short response as it is', () => {
    const text = shape(['a', 'b', 'c']);
    expect(foldLines(compareShapes(text, text)!)).toMatchObject([{ folded: false }]);
  });
});
