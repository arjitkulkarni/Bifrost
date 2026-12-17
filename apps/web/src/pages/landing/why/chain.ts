import { canonicalJson, sha256Hex } from '@/data/hash';

/** A short audit chain with the same rule as the API: hash(n) = sha256(hash(n-1) + entry n). */

export const GENESIS = '0'.repeat(64);

export interface Entry {
  seq: number;
  action: string;
  text: string;
}
export interface Sealed extends Entry {
  prevHash: string;
  hash: string;
}

export const ENTRIES: Entry[] = [
  { seq: 1, action: 'readiness.decided', text: '#184 is BLOCKED, score 37' },
  { seq: 2, action: 'pull_request.updated', text: 'kenji pushed a fix' },
  { seq: 3, action: 'readiness.decided', text: '#184 is READY, score 9' },
  { seq: 4, action: 'approval.recorded', text: 'ines approved the fix' },
];

const seal = ({ seq, action, text }: Entry, prevHash: string) =>
  sha256Hex(prevHash + canonicalJson({ seq, action, text }));

export async function sealAll(entries: readonly Entry[]): Promise<Sealed[]> {
  const out: Sealed[] = [];
  let prevHash = GENESIS;
  for (const { seq, action, text } of entries) {
    const hash = await seal({ seq, action, text }, prevHash);
    out.push({ seq, action, text, prevHash, hash });
    prevHash = hash;
  }
  return out;
}

/** Seals one entry again without touching the others, as someone covering their tracks would. */
export async function resealAt(chain: readonly Sealed[], index: number): Promise<Sealed[]> {
  const prevHash = chain[index - 1]?.hash ?? GENESIS;
  const hash = await seal(chain[index]!, prevHash);
  return chain.map((e, i) => (i === index ? { ...e, prevHash, hash } : e));
}

/** Index of the first entry that does not fit, or -1 when the chain is whole. */
export async function firstBroken(chain: readonly Sealed[]): Promise<number> {
  let prevHash = GENESIS;
  for (const [i, entry] of chain.entries()) {
    if (entry.prevHash !== prevHash || entry.hash !== (await seal(entry, prevHash))) return i;
    prevHash = entry.hash;
  }
  return -1;
}
