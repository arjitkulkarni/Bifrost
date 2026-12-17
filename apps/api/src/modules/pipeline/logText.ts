import { redact } from '../ai/redact';
import { withoutInvisible } from '../ai/safeText';

/** The excerpt of a log that is stored with evidence. */

const MAX_LOG = 8_000;
/**
 * Nobody reads a word of this length, and the patterns that look for secrets get slow on it: they
 * try every position of a long run. An encoded file in the output must not hold up the worker.
 */
const UNBROKEN = /\S{400,}/g;

/** Keeps the line breaks and the end, because the last lines of a log tell how it ended. */
export function logText(log: string): string {
  const lines = withoutInvisible(log).replace(
    UNBROKEN,
    (run) => `[${run.length} characters without a space left out]`,
  );
  const clean = redact(lines).trim();
  return clean.length > MAX_LOG ? `…${clean.slice(1 - MAX_LOG)}` : clean;
}
