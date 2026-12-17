import type { AuditLogDTO } from '@bifrost/shared';
import { GENESIS_HASH } from '@/data/audit';
import { canonicalJson, sha256Hex } from '@/data/hash';

/**
 * The check behind the page, in the open: the same calculation as verifyChain in the data layer
 * and verifyAuditChain in the API, but it also reports the two hashes that disagree, because the
 * page exists to show them. Tests keep it equal to both.
 *
 * Entries are always named by their number in the log (`seq`). Where an entry is in the part that
 * happens to be loaded is nobody's business outside of this file.
 */

/** Exactly the text that is hashed for one entry, after the previous entry's hash. */
export function contentOf(organizationId: string, entry: AuditLogDTO): string {
  const { seq, action, actor, target, metadata, ip, createdAt } = entry;
  return canonicalJson({ organizationId, seq, action, actor, target, metadata, ip, createdAt });
}

export const hashOf = (prevHash: string, content: string): Promise<string> =>
  sha256Hex(prevHash + content);

/** Why the chain breaks at an entry. */
export type Flaw =
  /** Its number does not follow the one before, so something between the two is missing. */
  | 'gap'
  /** It was hashed on top of another hash than the one the entry before it has. */
  | 'link'
  /** What it says and the hash that was recorded for it do not belong together. */
  | 'text';

export interface ChainCheck {
  /** Numbers of the first and the last entry that were checked. */
  first: number;
  last: number;
  /** How many entries were checked. */
  total: number;
  /** Entries that matched before the check stopped. */
  matched: number;
  brokenSeq: number | null;
  flaw: Flaw | null;
  /** What the broken entry hashes to now. Null while the chain holds. */
  recomputed: string | null;
  /** Time the hashing itself took. */
  ms: number;
}

/**
 * Finds the first entry that does not match. Every entry is hashed on top of the hash on record
 * for the one before it, so all of them can be worked out at the same time.
 *
 * `earlier` is the number of entries before the first one given here. The check then starts from
 * the hash that the first one carries, which says nothing about the entries before it.
 */
export async function checkChain(
  organizationId: string,
  entries: readonly AuditLogDTO[],
  earlier = 0,
): Promise<ChainCheck> {
  const started = performance.now();
  const start = earlier === 0 ? GENESIS_HASH : (entries[0]?.prevHash ?? GENESIS_HASH);
  const before = (i: number) => entries[i - 1]?.hash ?? start;
  const recomputed = await Promise.all(
    entries.map((entry, i) => hashOf(before(i), contentOf(organizationId, entry))),
  );
  const flawOf = (entry: AuditLogDTO, i: number): Flaw | null => {
    if (entry.seq !== earlier + i + 1) return 'gap';
    if (entry.prevHash !== before(i)) return 'link';
    return entry.hash === recomputed[i] ? null : 'text';
  };
  const broken = entries.findIndex((entry, i) => flawOf(entry, i) !== null);
  return {
    first: earlier + 1,
    last: entries.at(-1)?.seq ?? earlier,
    total: entries.length,
    matched: broken === -1 ? entries.length : broken,
    brokenSeq: entries[broken]?.seq ?? null,
    flaw: entries[broken] ? flawOf(entries[broken], broken) : null,
    recomputed: recomputed[broken] ?? null,
    ms: performance.now() - started,
  };
}

/** Whether the entries of a check are still the ones that are shown. More may have come since. */
export function isUnchanged(
  organizationId: string,
  checked: readonly AuditLogDTO[],
  entryAt: (seq: number) => AuditLogDTO | undefined,
): boolean {
  return checked.every((before) => {
    const now = entryAt(before.seq);
    return (
      now === before ||
      (now?.hash === before.hash &&
        now.prevHash === before.prevHash &&
        contentOf(organizationId, now) === contentOf(organizationId, before))
    );
  });
}

/** How an entry stands in the latest check. */
export type EntryState = 'unchecked' | 'checking' | 'matches' | 'broken' | 'unproven';

export function stateAfter(
  check: Pick<ChainCheck, 'first' | 'last' | 'brokenSeq'> | null,
  seq: number,
): EntryState {
  if (!check || seq < check.first || seq > check.last) return 'unchecked';
  if (check.brokenSeq === null || seq < check.brokenSeq) return 'matches';
  return seq === check.brokenSeq ? 'broken' : 'unproven';
}

/** Short form of a hash for places where the whole value does not fit. */
export const shortHash = (hash: string) => hash.slice(0, 8);
