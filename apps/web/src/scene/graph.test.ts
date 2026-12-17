import { describe, expect, it } from 'vitest';
import { describeImpact, gateFrom, gateLayer, impactFrom, planBlast } from './graph';
import type { SceneEdge, SceneNode, SceneStatus } from './types';

const node = (id: string, layer: number, kind = 'module', status?: SceneStatus): SceneNode => ({
  id,
  label: id,
  layer,
  kind,
  status,
});

/** contract <- route <- client <- page, checked by two checks, deployed to prod. */
const scenario = (contractCheck?: SceneStatus) => {
  const nodes = [
    node('page', 0),
    node('client', 0),
    node('route', 1, 'endpoint'),
    node('contract', 1, 'contract', 'changed'),
    node('collection', 2, 'collection'),
    node('tests', 3, 'check', 'passed'),
    node('compat', 3, 'check', contractCheck),
    node('prod', 4, 'environment'),
  ];
  const edges: SceneEdge[] = [
    { from: 'page', to: 'client' },
    { from: 'client', to: 'route' },
    { from: 'route', to: 'contract' },
    { from: 'contract', to: 'collection' },
    { from: 'tests', to: 'route' },
    { from: 'compat', to: 'client' },
    { from: 'prod', to: 'tests' },
    { from: 'prod', to: 'compat' },
  ];
  return { nodes, edges };
};

describe('impactFrom', () => {
  it('walks from a dependency to its dependents, counting hops', () => {
    const { nodes, edges } = scenario();
    expect(Object.fromEntries(impactFrom(nodes, edges, 'contract'))).toEqual({
      contract: 0,
      route: 1,
      client: 2,
      tests: 2,
      page: 3,
      compat: 3,
      prod: 3,
    });
  });

  it('never reaches what the origin itself depends on', () => {
    const { nodes, edges } = scenario();
    expect(impactFrom(nodes, edges, 'contract').has('collection')).toBe(false);
  });

  it('terminates on cycles and keeps the shortest distance', () => {
    const nodes = [node('a', 0), node('b', 0), node('c', 0)];
    const edges = [
      { from: 'b', to: 'a' },
      { from: 'c', to: 'b' },
      { from: 'a', to: 'c' },
      { from: 'c', to: 'a' },
    ];
    expect([...impactFrom(nodes, edges, 'a')]).toEqual([
      ['a', 0],
      ['b', 1],
      ['c', 1],
    ]);
  });

  it('is empty for no origin or an unknown one, and skips edges to unknown nodes', () => {
    const nodes = [node('a', 0)];
    const edges = [{ from: 'ghost', to: 'a' }];
    expect(impactFrom(nodes, edges, null).size).toBe(0);
    expect(impactFrom(nodes, edges, 'ghost').size).toBe(0);
    expect([...impactFrom(nodes, edges, 'a').keys()]).toEqual(['a']);
  });
});

describe('gate', () => {
  it('follows the decision precedence: failed, then missing, then warning, then passed', () => {
    expect(gateFrom(['passed', 'warning', 'unknown', 'failed'])).toBe('blocked');
    expect(gateFrom(['passed', 'warning', 'unknown'])).toBe('incomplete');
    expect(gateFrom(['passed', 'warning'])).toBe('warning');
    expect(gateFrom(['changed', 'passed'])).toBe('ready');
  });

  it('claims nothing when no outcome was supplied', () => {
    expect(gateFrom(['changed', 'affected', 'idle', undefined])).toBe('idle');
  });

  it('exists only in front of a deployment target on the last layer', () => {
    expect(gateLayer(scenario().nodes)).toBe(4);
    expect(gateLayer([node('a', 0), node('b', 1)])).toBeNull();
    expect(gateLayer([node('prod', 0, 'environment')])).toBeNull();
    expect(gateLayer([])).toBeNull();
  });
});

describe('planBlast', () => {
  it('reacts hop by hop, and the gate speaks after the last check', () => {
    const { nodes, edges } = scenario('passed');
    const { arrival, gateAt, gate, end } = planBlast(nodes, edges, 'contract');
    expect(arrival.get('contract')).toBe(0);
    expect(arrival.get('route')!).toBeLessThan(arrival.get('client')!);
    expect(arrival.get('client')!).toBeLessThan(arrival.get('compat')!);
    expect(gate).toBe('ready');
    expect(gateAt).toBeGreaterThan(arrival.get('compat')!);
    expect(arrival.get('prod')!).toBeGreaterThan(gateAt);
    expect(end).toBe(arrival.get('prod'));
  });

  it.each([
    ['failed', 'blocked'],
    ['unknown', 'incomplete'],
  ] as const)('keeps production untouched when a check is %s', (status, gate) => {
    const { nodes, edges } = scenario(status);
    const blast = planBlast(nodes, edges, 'contract');
    expect(blast.gate).toBe(gate);
    expect(blast.arrival.get('prod')).toBe(Infinity);
    expect(blast.shown.get('prod')).toBe('idle');
    expect(Number.isFinite(blast.end)).toBe(true);
  });

  it('leaves the gate neutral when the change does not lead to production', () => {
    const { nodes, edges } = scenario('failed');
    expect(planBlast(nodes, edges, 'page').gate).toBe('idle');
  });

  it('compresses long chains so the story stays short', () => {
    const nodes = Array.from({ length: 40 }, (_, i) => node(`n${i}`, 0));
    const edges = nodes.slice(1).map((n, i) => ({ from: n.id, to: `n${i}` }));
    expect(planBlast(nodes, edges, 'n0').end).toBeLessThan(5);
  });

  it('shows supplied outcomes without an origin only when asked to', () => {
    const { nodes, edges } = scenario('failed');
    expect(planBlast(nodes, edges, null).shown.get('compat')).toBe('idle');
    expect(planBlast(nodes, edges, null).gate).toBe('idle');
    expect(planBlast(nodes, edges, null, true).shown.get('compat')).toBe('failed');
    expect(planBlast(nodes, edges, null, true).gate).toBe('blocked');
  });
});

describe('describeImpact', () => {
  it('says what failed and that production is not reached', () => {
    const { nodes, edges } = scenario('failed');
    const text = describeImpact(nodes, edges, 'contract');
    expect(text).toContain('A change to contract reaches 5 parts');
    expect(text).toContain('Failed: compat.');
    expect(text).toContain('Crossing to production: blocked, so it does not reach prod.');
  });

  it('never reports a missing result as passed', () => {
    const { nodes, edges } = scenario('unknown');
    const text = describeImpact(nodes, edges, 'contract');
    expect(text).toContain('Not run: compat.');
    expect(text).toContain('Passed: tests.');
  });

  it('is silent without an origin and plain when nothing depends on it', () => {
    const { nodes, edges } = scenario();
    expect(describeImpact(nodes, edges, null)).toBe('');
    expect(describeImpact(nodes, edges, 'page')).toBe('Nothing on this map depends on page.');
  });
});
