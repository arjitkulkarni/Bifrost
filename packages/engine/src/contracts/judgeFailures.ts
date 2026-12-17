/**
 * Judges what consumer code reads from the answers to failed requests.
 *
 * Error bodies are no declared contract, and a proxy or a package may send further ones. But when
 * the repository answered with `{ reason }` before the pull request and does not any more, the
 * code that shows `body.reason` is broken just the same, and "passed" would hide it.
 */
import type { ConsumerCall, FailureRead } from '../types';
import { diffShapes } from './diffShapes';
import type { IndexedEndpoint } from './endpoints';
import type { Finding } from './findings';
import { followPath } from './readPath';
import type { KnownUse } from './usage';
import { alternativesAt, isReturned, readKey } from './uses';

export function judgeFailures(
  call: ConsumerCall,
  base: IndexedEndpoint | undefined,
  head: IndexedEndpoint,
  known: KnownUse,
): Finding[] {
  const findings: Finding[] = [];
  const alternativesOf = alternativesAt(call);
  // A read that does not look at the status first may still mean the field of an error body.
  const unchecked: FailureRead[] = call.reads.filter((r) =>
    isReturned(base?.errorResponse, r.path),
  );
  for (const read of [...(call.failureReads ?? []), ...unchecked]) {
    const { path, location, isHttpError } = read;
    // Judged as a field of the successful response, or sent with one at least.
    if (!isHttpError && [base?.response, head.response].some((r) => isReturned(r, path))) continue;
    const isReplaced = alternativesOf(read)?.some((other) => isReturned(head.errorResponse, other));
    if (path.length === 0 || isReplaced) continue;
    const verdict = judgeRead(path, base, head, !known.failureReads.has(readKey(path)));
    if (verdict) findings.push({ basis: 'read', locations: [location], ...verdict });
  }
  return findings;
}

function judgeRead(
  path: string[],
  base: IndexedEndpoint | undefined,
  head: IndexedEndpoint,
  isNew: boolean,
): Omit<Finding, 'basis' | 'locations'> | undefined {
  const wasSent = isReturned(base?.errorResponse, path);
  const now = head.errorResponse && followPath(head.errorResponse, path);
  const field = now?.field ?? path.join('.');
  if (now?.state === 'present' || now?.state === 'optional' || now?.isBelowNull) return undefined;

  if (now?.state === 'missing') {
    if (wasSent) {
      const renames = diffShapes(base?.errorResponse, head.errorResponse).possibleRenames;
      const renamed = renames.find((r) => r.from === field)?.to;
      const hint = renamed === undefined ? '' : `, possibly renamed to ${renamed}`;
      return {
        status: 'failed',
        severity: 'high',
        required: true,
        field,
        problem: 'missing',
        text: `${field} is no longer part of the answer to failed requests${hint}`,
      };
    }
    if (!isNew) return undefined;
    return {
      status: 'warning',
      severity: 'medium',
      required: false,
      field,
      problem: 'missing',
      text: `This pull request starts reading ${field} from failed requests, and no answer to them with that field was found`,
    };
  }
  if (!wasSent) return undefined;
  return {
    status: 'unknown',
    severity: 'medium',
    required: false,
    field,
    problem: 'other',
    text: `It can no longer be determined whether the answer to failed requests contains ${field}`,
  };
}
