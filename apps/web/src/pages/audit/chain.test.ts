import { createHash } from 'node:crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { canonicalJson, type AuditLogDTO } from '@bifrost/shared';
import { appendEntries, GENESIS_HASH, verifyChain } from '@/data/audit';
import type { AuditDraft } from '@/data/types';
import { audit as recorded, auditVerify, organization } from '@/testing/fixtures';
import { checkChain, contentOf, hashOf, isUnchanged, stateAfter } from './chain';

const ORG = 'a'.repeat(24);
const draft = (n: number): AuditDraft => ({
  action: 'decision.recorded',
  actor: { type: 'system', id: null, name: 'Bifröst' },
  target: { type: 'pull_request', id: String(n) },
  metadata: { decision: n === 3 ? 'BLOCKED' : 'READY', number: n },
  createdAt: new Date(1_700_000_000_000 + n * 1000).toISOString(),
});
const chain = () => appendEntries(ORG, [], [1, 2, 3, 4, 5].map(draft), () => 0);
const statesOf = (check: Parameters<typeof stateAfter>[0], seqs: number[]) =>
  seqs.map((seq) => stateAfter(check, seq));

describe('checkChain', () => {
  it('agrees with the data layer on an intact chain', async () => {
    const entries = await chain();
    const check = await checkChain(ORG, entries);
    expect(check).toMatchObject({
      first: 1,
      last: 5,
      total: 5,
      matched: 5,
      brokenSeq: null,
      flaw: null,
      recomputed: null,
    });
    expect(await verifyChain(ORG, entries)).toEqual({
      valid: true,
      checked: check.matched,
      firstBrokenSeq: check.brokenSeq,
    });
  });

  it('stops at an altered entry and reports what it hashes to now', async () => {
    const entries = await chain();
    entries[2] = { ...entries[2]!, metadata: { decision: 'READY', number: 3 } };
    const check = await checkChain(ORG, entries);
    expect(check).toMatchObject({ matched: 2, brokenSeq: 3, flaw: 'text' });
    expect(check.recomputed).toBe(await hashOf(entries[1]!.hash, contentOf(ORG, entries[2]!)));
    expect(check.recomputed).not.toBe(entries[2]!.hash);
    expect(await verifyChain(ORG, entries)).toEqual({
      valid: false,
      checked: 2,
      firstBrokenSeq: 3,
    });
    expect(statesOf(check, [1, 2, 3, 4, 5])).toEqual([
      'matches',
      'matches',
      'broken',
      'unproven',
      'unproven',
    ]);
  });

  it('notices a removed entry', async () => {
    const entries = await chain();
    entries.splice(1, 1);
    expect(await checkChain(ORG, entries)).toMatchObject({
      matched: 1,
      brokenSeq: 3,
      flaw: 'gap',
    });
  });

  it('notices an entry that was rewritten together with its own hash', async () => {
    const entries = await chain();
    const altered: AuditLogDTO = { ...entries[2]!, metadata: { decision: 'READY', number: 3 } };
    entries[2] = { ...altered, hash: await hashOf(altered.prevHash, contentOf(ORG, altered)) };
    // The entry itself adds up now. The next one was hashed on top of what it was before.
    expect(await checkChain(ORG, entries)).toMatchObject({
      matched: 3,
      brokenSeq: 4,
      flaw: 'link',
    });
  });

  it('checks the newest part of a longer chain on its own', async () => {
    const entries = (await chain()).slice(2);
    expect(await checkChain(ORG, entries, 2)).toMatchObject({
      first: 3,
      last: 5,
      matched: 3,
      brokenSeq: null,
    });
    // As a chain of its own it is cut off at the front.
    expect(await checkChain(ORG, entries)).toMatchObject({ matched: 0, brokenSeq: 3, flaw: 'gap' });
    entries[1] = { ...entries[1]!, actor: { type: 'user', id: '1', name: 'Somebody else' } };
    expect(await checkChain(ORG, entries, 2)).toMatchObject({ matched: 1, brokenSeq: 4 });
  });
});

describe('a result after the log went on', () => {
  it('says nothing about entries outside of what was checked', async () => {
    const check = await checkChain(ORG, (await chain()).slice(2), 2);
    expect(statesOf(check, [2, 3, 5, 6])).toEqual(['unchecked', 'matches', 'matches', 'unchecked']);
    expect(statesOf(null, [3])).toEqual(['unchecked']);
  });

  it('stays valid when entries are added and not when a checked one is another now', async () => {
    const entries = await chain();
    const checked = entries.slice(0, 4);
    const lookUp = (list: readonly AuditLogDTO[]) => (seq: number) =>
      list.find((entry) => entry.seq === seq);
    expect(isUnchanged(ORG, checked, lookUp(entries))).toBe(true);
    // Read again from the API, every entry is a new object.
    expect(isUnchanged(ORG, checked, lookUp(structuredClone(entries)))).toBe(true);
    expect(isUnchanged(ORG, checked, lookUp(entries.slice(0, 3)))).toBe(false);
    const altered = structuredClone(entries);
    altered[1]!.metadata.number = 20;
    expect(isUnchanged(ORG, checked, lookUp(altered))).toBe(false);
  });
});

/**
 * The fixtures are answers of the API. Their hashes were worked out by computeAuditHash in
 * apps/api/src/modules/audit/service.ts when the entries were written.
 */
describe('entries recorded from the API', () => {
  const entries = recorded.items.toSorted((a, b) => a.seq - b.seq);
  /** The calculation of the API, with the same two functions that it is made of. */
  const hashOfApi = (prevHash: string, entry: AuditLogDTO) => {
    const { seq, action, actor, target, metadata, ip, createdAt } = entry;
    const organizationId = organization.id;
    const fields = { organizationId, seq, action, actor, target, metadata, ip, createdAt };
    return createHash('sha256')
      .update(prevHash + canonicalJson(fields))
      .digest('hex');
  };

  afterEach(() => void vi.unstubAllGlobals());

  it('hash to what the API recorded for them', async () => {
    expect(entries.length).toBeGreaterThan(20);
    expect(entries[0]).toMatchObject({ seq: 1, prevHash: GENESIS_HASH });
    for (const entry of entries) {
      const here = await hashOf(entry.prevHash, contentOf(organization.id, entry));
      expect(here, `entry ${entry.seq}, ${entry.action}`).toBe(entry.hash);
      expect(hashOfApi(entry.prevHash, entry)).toBe(entry.hash);
    }
  });

  it('give the same answer as the check of the API', async () => {
    const check = await checkChain(organization.id, entries);
    expect(check).toMatchObject({ first: 1, matched: entries.length, brokenSeq: null });
    expect(auditVerify).toEqual({ valid: true, checked: entries.length, firstBrokenSeq: null });
  });

  it('hash to the same without crypto.subtle, which plain http does not have', async () => {
    vi.stubGlobal('crypto', {});
    expect(await checkChain(organization.id, entries)).toMatchObject({
      matched: entries.length,
      brokenSeq: null,
    });
  });

  it('keep names and comments in other scripts apart, as the API does', async () => {
    const entry: AuditLogDTO = {
      ...entries[3]!,
      actor: { type: 'user', id: 'u1', name: 'Žofie Ångström 山田' },
      metadata: { comment: 'Bifröst   "quoted" \\ \t 🌉', nested: { b: [1, null], a: 0.1 } },
    };
    expect(await hashOf(entry.prevHash, contentOf(organization.id, entry))).toBe(
      hashOfApi(entry.prevHash, entry),
    );
  });
});
