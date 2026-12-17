import type { EvidenceDraft } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { withUniqueKeys } from '../../src/checks/evidenceKeys';

const draft = (key: string, over: Partial<EvidenceDraft> = {}): EvidenceDraft => ({
  key,
  category: 'api_contract',
  checkName: 'Check',
  status: 'passed',
  severity: 'info',
  required: false,
  title: 'Title',
  summary: '',
  executor: 'static',
  details: {},
  relatedNodeIds: [],
  ...over,
});
const forEndpoint = (key: string, endpointKey: string, over: Partial<EvidenceDraft> = {}) =>
  draft(key, { details: { endpointKey }, ...over });

describe('withUniqueKeys', () => {
  it('sorts by key and leaves unique keys alone', () => {
    const drafts = [draft('b'), draft('a')];
    expect(withUniqueKeys(drafts)).toEqual([drafts[1], drafts[0]]);
    expect(drafts.map((d) => d.key)).toEqual(['b', 'a']);
  });

  it('keeps different drafts with one key and drops exact repetitions', () => {
    const result = withUniqueKeys([
      forEndpoint('k', 'acme/b GET /x', { status: 'failed' }),
      forEndpoint('k', 'acme/a GET /x'),
      forEndpoint('k', 'acme/a GET /x'),
    ]);
    expect(result.map((d) => [d.key, d.details.endpointKey, d.status])).toEqual([
      ['k', 'acme/a GET /x', 'passed'],
      ['k#2', 'acme/b GET /x', 'failed'],
    ]);
  });

  it('gives an endpoint the same key when its result changes between two runs', () => {
    const keyOfB = (status: EvidenceDraft['status']) =>
      withUniqueKeys([
        forEndpoint('k', 'b', { status, category: 'impact' }),
        forEndpoint('k', 'a', { status: 'warning' }),
      ]).find((d) => d.details.endpointKey === 'b')?.key;
    expect(keyOfB('passed')).toBe('k#2');
    expect(keyOfB('failed')).toBe('k#2');
  });

  it('never produces a key that another draft already has', () => {
    const result = withUniqueKeys([
      forEndpoint('users.ts', '1'),
      forEndpoint('users.ts', '2'),
      draft('users.ts#2'),
    ]);
    expect(result.map((d) => d.key)).toEqual(['users.ts', 'users.ts#2', 'users.ts#3']);
    expect(result[1]!.details).toEqual({});
  });

  it('does not depend on the order of its input', () => {
    const drafts = [
      forEndpoint('k', 'c'),
      forEndpoint('k', 'a'),
      draft('z'),
      forEndpoint('k', 'b'),
      draft('k', { summary: 'no endpoint' }),
    ];
    expect(withUniqueKeys([...drafts].reverse())).toEqual(withUniqueKeys(drafts));
  });
});
