import { evidenceDraftSchema, type EvidenceDraft } from '@bifrost/shared';
import { expect } from 'vitest';
import { checkContracts, diffEndpointContracts } from '../../src/contracts';
import { buildDependencyGraph } from '../../src/graph/buildGraph';
import type { FileChange, RepoModel } from '../../src/types';
import { API, BASE_SHA, HEAD_SHA } from '../graph/builders';

/** Runs the contract check the way the orchestrator does, and validates every draft. */
export function check(
  base: RepoModel[],
  head: RepoModel[],
  options: { pr?: string; changes?: FileChange[] } = {},
): EvidenceDraft[] {
  const drafts = checkContracts({
    base,
    head,
    baseLinks: buildDependencyGraph(base).links,
    headLinks: buildDependencyGraph(head).links,
    contractChanges: diffEndpointContracts(base, head),
    prRepoKey: options.pr ?? API,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
    ...(options.changes ? { changes: options.changes } : {}),
  });
  for (const d of drafts) {
    expect(evidenceDraftSchema.safeParse(d).success).toBe(true);
    // Stored in MongoDB and hashed: details have to survive a JSON round trip unchanged.
    expect(JSON.parse(JSON.stringify(d.details))).toEqual(d.details);
  }
  expect(new Set(drafts.map((d) => d.key)).size).toBe(drafts.length);
  return drafts;
}

export function only(drafts: EvidenceDraft[]): EvidenceDraft {
  expect(drafts.map((d) => d.key)).toHaveLength(1);
  return drafts[0]!;
}

export const outcome = (d: EvidenceDraft) =>
  `${d.status}/${d.severity}/${d.required ? 'required' : 'optional'}`;
