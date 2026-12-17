import type { EvidenceDraft } from '@bifrost/shared';
import { canonicalJson } from '../util/hash';
import { compareText } from './common';

/**
 * Makes evidence keys unique and puts the evidence in its final order.
 *
 * The database accepts each key once per validation run, so a duplicate would make the whole
 * analysis fail to store. Two drafts can share a key for a good reason: two services may serve the
 * same method and path to one file. Both are kept, and the later one gets a numbered key. Only a
 * draft that repeats another one word for word is dropped.
 *
 * The outcome depends on the content of the drafts and not on the order they come in. The endpoint
 * decides first, so that a key means the same thing when the pull request is analysed again.
 */
export function withUniqueKeys(drafts: readonly EvidenceDraft[]): EvidenceDraft[] {
  const distinct = new Map(drafts.map((draft) => [canonicalJson(draft), draft]));
  const sorted = [...distinct].sort(
    ([contentA, a], [contentB, b]) =>
      compareText(a.key, b.key) ||
      compareText(endpointOf(a), endpointOf(b)) ||
      compareText(contentA, contentB),
  );
  // A numbered key could collide with a file that is really called `users.ts#2`.
  const taken = new Set(drafts.map((d) => d.key));
  let previousKey: string | undefined;
  return sorted
    .map(([, draft]) => {
      const isFirst = draft.key !== previousKey;
      previousKey = draft.key;
      if (isFirst) return draft;
      let count = 2;
      while (taken.has(`${draft.key}#${count}`)) count += 1;
      const key = `${draft.key}#${count}`;
      taken.add(key);
      return { ...draft, key };
    })
    .sort((a, b) => compareText(a.key, b.key));
}

const endpointOf = (draft: EvidenceDraft): string => String(draft.details.endpointKey ?? '');
