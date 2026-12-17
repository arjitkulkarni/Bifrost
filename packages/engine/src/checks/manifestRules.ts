import type { SecurityEvidenceDetails } from '@bifrost/shared';
import { CONFIG_FILE } from '../extract/core/config';
import { hideSecrets } from './secretScan';

/** What the comparison of two manifests finds, and how text from a manifest is printed. */

/** One rule that is weaker than before. */
export interface WeakerRule {
  /** Kind and subject, for example "check-removed:typecheck". */
  rule: string;
  /** What changed, as a clause without a full stop. It also serves as a title. */
  change: string;
  /** More about it, as complete sentences. */
  detail?: string;
  /** Parts of the graph that exist in the new version and that this rule was about. */
  nodeIds?: string[];
}

/** A name such as `env.required` stays as it is written, an ordinary word gets its capital. */
export const sentence = (clause: string): string =>
  /^[a-z]+ /.test(clause) ? clause[0]!.toUpperCase() + clause.slice(1) : clause;

/** The place is always line 1: the comparison sees the two parsed files and not their text. */
export const findingOf = ({
  rule,
  change,
  detail,
}: WeakerRule): SecurityEvidenceDetails['findings'][number] => ({
  file: CONFIG_FILE,
  line: 1,
  rule,
  message: `${sentence(change)}.${detail === undefined ? '' : ` ${detail}`}`,
});

const MAX_READ = 20_000;
const MAX_SHOWN = 120;

/**
 * Text of a manifest as it is printed: on one line, without credentials and not endless. Everybody
 * who can open a pull request can write anything into that file.
 */
export function shown(text: string): string {
  const isCut = text.length > MAX_READ;
  // Half of a credential would not be recognised, so a text that is cut also loses its last word.
  const whole = isCut ? text.slice(0, text.lastIndexOf(' ', MAX_READ) + 1) : text;
  const line = hideSecrets(whole)
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, ' ')
    .trim();
  return isCut || line.length > MAX_SHOWN ? `${line.slice(0, MAX_SHOWN)}…` : line;
}

export const quoted = (text: string): string => `"${shown(text)}"`;
