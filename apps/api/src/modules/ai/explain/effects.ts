import type { EvidenceFact, ExplanationFacts } from '../facts';
import { quotable } from '../safeText';
import { list, type Place } from './words';

/**
 * What people would notice. It depends on what kind of program is behind a line of code: an empty
 * space on a screen, or a service that goes on with incomplete data.
 */

const SCREEN_FILE = /\.(?:jsx|tsx|vue|svelte|astro)$/i;

interface Affected {
  evidence: readonly EvidenceFact[];
  facts: ExplanationFacts;
  /** The repository whose code depends on the change. */
  repoKey: string;
  places: readonly Place[];
}

/** The affected part by the name its owners gave it, and whether people look at it. */
export function peopleOf({ evidence, facts, repoKey, places }: Affected): {
  name: string;
  isScreen: boolean;
} {
  const related = new Set(evidence.flatMap((e) => e.relatedNodeIds));
  const parts = facts.components.filter((c) => c.repoKey === repoKey && related.has(c.nodeId));
  const screens = parts.filter((c) => c.kind === 'frontend');
  const named = screens.length > 0 ? screens : parts;
  return {
    name: named.length > 0 ? list(named.map((c) => quotable(c.name, 80))) : quotable(repoKey),
    isScreen:
      screens.length > 0 ||
      (parts.every((c) => c.kind === null) && places.some((p) => SCREEN_FILE.test(p.file))),
  };
}

export function effectOfMissing(
  affected: Affected & {
    /** The fields as they stand in a sentence. */
    fields: string;
    isOne: boolean;
    /** The value is still there, but not in the form the code expects. */
    isWrongForm?: boolean;
  },
): string {
  const { fields, isOne } = affected;
  const { name, isScreen } = peopleOf(affected);
  if (affected.isWrongForm) {
    return isScreen
      ? `People using ${name} could see a wrong value there, or an error where the code expects the old form`
      : `${name} would work with a value it does not expect, so it can fail or store something wrong`;
  }
  return isScreen
    ? `People using ${name} would see an empty space where ${fields} ${isOne ? 'belongs' : 'belong'}, or an error where the code works with the value`
    : `${name} would get no value for ${fields} there, so it can fail or go on with incomplete data`;
}
