import type { Shape } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { endpoint, extract } from './helpers';
import { DESCRIBED, KNOWN_LIMITS, SETUP, UNDETERMINED } from './runtime/snippets';

/**
 * Compares the extracted response with the real one. The snippets of this test (never code of an
 * analysed repository) run here, and the JSON they send must fit the shape the engine claims.
 */

async function sentBy(code: string): Promise<unknown> {
  const sent: string[] = [];
  const res: Record<string, unknown> = {};
  const send = (body: unknown) => (sent.push(JSON.stringify(body)), res);
  Object.assign(res, { status: () => res, set: () => res, json: send, send });
  const run = new Function('req', 'res', `return (async () => { ${SETUP}\n${code} })();`);
  await run({}, res);
  return JSON.parse(sent[0]!);
}

const claimedFor = (code: string): Shape | undefined =>
  endpoint(
    extract({
      'src/app.js': `import express from 'express';\nconst app = express();\n${SETUP}\napp.get('/x', async (req, res) => { ${code} });`,
    }),
    'GET /x',
  ).response;

const kindOf = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

/** What the shape says about the value that is not true; for a union, of the closest option. */
function contradictions(value: unknown, shape: Shape | undefined, path = ''): string[] {
  const options = shape?.kind === 'union' ? (shape.options ?? []) : shape ? [shape] : [];
  if (options.length === 0 || options.some((o) => o.kind === 'unknown')) return [];
  const kind = kindOf(value);
  const fitting = options.filter((o) =>
    o.kind === 'literal' ? o.literal === value : o.kind === kind,
  );
  if (fitting.length === 0)
    return [`${path || 'body'}: ${kind}, not ${options.map((o) => o.kind).join(' | ')}`];
  const found = fitting.map((option) => {
    if (Array.isArray(value))
      return value.flatMap((entry) => contradictions(entry, option.element, `${path}[]`));
    if (kind !== 'object') return [];
    const sent = value as Record<string, unknown>;
    const claimed = option.properties ?? {};
    return [
      ...Object.entries(sent).flatMap(([key, inner]) =>
        Object.hasOwn(claimed, key)
          ? contradictions(inner, claimed[key]!.shape, `${path}.${key}`)
          : [`${path}.${key} is sent, but not described`],
      ),
      ...Object.keys(claimed)
        .filter((key) => !claimed[key]!.optional && !Object.hasOwn(sent, key))
        .map((key) => `${path}.${key} is promised, but not sent`),
    ];
  });
  return found.sort((a, b) => a.length - b.length)[0]!;
}

describe('responses compared with what the code really sends', () => {
  it.each(Object.entries(DESCRIBED))('%s', async (_name, code) => {
    const claimed = claimedFor(code);
    expect(contradictions(await sentBy(code), claimed)).toEqual([]);
    expect(claimed?.kind).not.toBe('unknown');
  });

  it.each(Object.entries(UNDETERMINED))('%s: not known', async (_name, code) => {
    expect(await sentBy(code)).toBeDefined();
    expect(claimedFor(code)?.kind).toBe('unknown');
  });

  it.fails.each(Object.entries(KNOWN_LIMITS))('%s: known limit', async (_name, code) => {
    expect(contradictions(await sentBy(code), claimedFor(code))).toEqual([]);
  });
});
