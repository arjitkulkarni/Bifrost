import { createHash } from 'node:crypto';
import { canonicalJson } from '@bifrost/shared';

/** Hash helpers. `canonicalJson` lives in @bifrost/shared so browser and server agree on it. */
export { canonicalJson };

export function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Stable fingerprint of any JSON-like value: "same inputs ⇒ same hash". */
export const fingerprint = (value: unknown) => sha256(canonicalJson(value));
