/** The input fingerprint: equal for equal inputs, different for any change. */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { assessRisk } from '../../src/risk/assess';
import { scoreRisk, type AssessRiskInput } from '../../src/risk/score';
import { API, CROSS_REPOSITORY_CHANGE, input, list, WEB } from './helpers';

const full = (): AssessRiskInput =>
  structuredClone(
    input({
      evidence: list(
        {
          category: 'api_contract',
          status: 'failed',
          relatedNodeIds: [API, WEB],
          details: {
            endpointKey: 'acme/api GET /api/users/:param',
            missingReads: [{ field: 'name', line: 3 }],
            flag: true,
            gone: null,
          },
        },
        { status: 'passed', relatedNodeIds: [API] },
      ),
      impact: { ...CROSS_REPOSITORY_CHANGE, limitations: ['one', 'two'] },
      componentCriticality: { [API]: 'high', [WEB]: 'medium' },
    }),
  );

const hashOf = (value: AssessRiskInput) => assessRisk(value).inputHash;

/** Applies `change` to the entries of every object, at any depth. */
function mapEntries(
  value: unknown,
  change: (entries: [string, unknown][]) => [string, unknown][],
): unknown {
  if (Array.isArray(value)) return value.map((v) => mapEntries(v, change));
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(
    change(Object.entries(value)).map(([k, v]) => [k, mapEntries(v, change)]),
  );
}

it('adds the hash and changes nothing else', () => {
  const { inputHash, ...rest } = assessRisk(full());
  expect(rest).toEqual(scoreRisk(full()));
  expect(inputHash).toMatch(/^[0-9a-f]{64}$/);
});

it('does not modify its input, even when frozen', () => {
  const freeze = (value: unknown): void => {
    if (value === null || typeof value !== 'object') return;
    Object.values(Object.freeze(value)).forEach(freeze);
  };
  const value = full();
  freeze(value);
  expect(() => assessRisk(value)).not.toThrow();
  expect(value).toEqual(full());
});

it('is stable across object key order and a JSON round trip', () => {
  const reversed = mapEntries(full(), (entries) => [...entries].reverse()) as AssessRiskInput;
  expect(hashOf(reversed)).toBe(hashOf(full()));
  expect(hashOf(JSON.parse(JSON.stringify(full())) as AssessRiskInput)).toBe(hashOf(full()));
});

it('ignores fields that are not part of the contract', () => {
  const wider = full();
  Object.assign(wider.evidence[0]!, { createdAt: '2026-01-01', durationMs: 12 });
  expect(hashOf(wider)).toBe(hashOf(full()));
});

describe('every input matters', () => {
  const changeLeaf = (value: unknown) => {
    if (typeof value === 'boolean') return !value;
    if (typeof value === 'number') return value / 2 + 0.25;
    return `${String(value)}~`;
  };

  /** One copy of the input per leaf, with only that leaf changed. */
  function mutations(): [string, AssessRiskInput][] {
    const out: [string, AssessRiskInput][] = [];
    const walk = (node: object, path: string[]) => {
      for (const [key, value] of Object.entries(node)) {
        if (value !== null && typeof value === 'object') {
          walk(value, [...path, key]);
          continue;
        }
        const copy = full();
        let parent = copy as unknown as Record<string, unknown>;
        for (const step of path) parent = parent[step] as Record<string, unknown>;
        parent[key] = changeLeaf(value);
        out.push([[...path, key].join('.'), copy]);
      }
    };
    walk(full(), []);
    return out;
  }

  // These accept only valid values, so the table below changes them instead.
  const guarded =
    /^evidence\.\d+\.(status|severity|category)$|^componentCriticality|^policy\.weights/;

  it('gives a different hash for every changed leaf', () => {
    const changed = mutations().filter(([path]) => !guarded.test(path));
    expect(changed.length).toBeGreaterThan(70);
    const hashes = new Map([[hashOf(full()), 'the original']]);
    for (const [path, value] of changed) {
      const hash = hashOf(value);
      expect(hashes.get(hash), `${path} has the same hash as another input`).toBeUndefined();
      hashes.set(hash, path);
    }
  });

  const edits: [string, (value: AssessRiskInput) => void][] = [
    ['status', (v) => (v.evidence[1]!.status = 'warning')],
    ['severity', (v) => (v.evidence[1]!.severity = 'low')],
    ['category', (v) => (v.evidence[1]!.category = 'build')],
    ['criticality', (v) => (v.componentCriticality[API] = 'low')],
    ['another criticality', (v) => (v.componentCriticality['component:x/y:z'] = 'low')],
    ['weights', (v) => (v.policy.weights = { ...v.policy.weights, C: 0.2, D: 0.25 })],
    ['gate order', (v) => v.policy.gates.reverse()],
    ['removed evidence', (v) => v.evidence.pop()],
    ['duplicated evidence', (v) => v.evidence.push(structuredClone(v.evidence[1]!))],
    ['removed details', (v) => delete v.evidence[0]!.details],
    ['removed limitation', (v) => v.impact.limitations.pop()],
    ['path order', (v) => v.impact.impacted.at(-1)!.path.reverse()],
  ];
  it.each(edits)('%s', (_, edit) => {
    const value = full();
    edit(value);
    expect(hashOf(value)).not.toBe(hashOf(full()));
  });

  it('tells apart details that look alike', () => {
    // __proto__ is the interesting one: plain canonical JSON drops it.
    const shapes = [
      '{}',
      '[]',
      'null',
      '{"a":[1,2]}',
      '{"a":[2,1]}',
      '{"a":{"entries":[]}}',
      '{"a":[]}',
      '{"__proto__":{"a":1}}',
      '{"__proto__":{"a":2}}',
      '{"constructor":{"a":1}}',
    ];
    const hashes = shapes.map((json) => {
      const value = full();
      value.evidence[0]!.details = { shape: JSON.parse(json) as unknown };
      return hashOf(value);
    });
    expect(new Set(hashes).size).toBe(shapes.length);
  });
});

it('is a SHA-256 of the canonical JSON (catches accidental changes to what is hashed)', () => {
  const minimal = input();
  const sorted = mapEntries({ ...minimal, evidence: [] }, (entries) =>
    [...entries].sort(([a], [b]) => (a < b ? -1 : 1)),
  );
  const expected = createHash('sha256').update(JSON.stringify(sorted)).digest('hex');
  expect(hashOf(minimal)).toBe(expected);
});
