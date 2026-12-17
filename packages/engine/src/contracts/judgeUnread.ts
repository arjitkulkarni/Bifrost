/**
 * Judges fields that were removed or changed although no read of them was found.
 *
 * Whether that is fine depends on how well the use of the response is known. Missing knowledge is
 * stated instead of passing.
 */
import { listText } from '../checks/common';
import type { ConsumerCall } from '../types';
import { pathText, ROOT, type ShapeDiff } from './diffShapes';
import type { Finding } from './findings';
import { subject, type LinkContext } from './judgeReads';
import { followPath } from './readPath';
import { viewOf } from './shapeView';
import { readKey, type FieldUse } from './uses';

export function judgeUnread(
  call: ConsumerCall,
  uses: ReadonlyMap<string, FieldUse>,
  ctx: LinkContext,
): Finding[] {
  const finding = (status: 'unknown' | 'warning', required: boolean, text: string): Finding => ({
    status,
    severity: status === 'unknown' ? (required ? 'high' : 'medium') : 'medium',
    required,
    field: ROOT,
    basis: 'response',
    problem: 'other',
    text,
    locations: [call.location],
  });
  const gap = unseenNeeds(call, uses, ctx);
  const findings = gap === undefined ? [] : [finding('unknown', false, gap)];

  const reads = [...uses.values()].map((use) => pathText(use.path));
  const changed = (ctx.diff ? riskyFields(ctx.diff) : []).filter(
    (field) => !reads.some((read) => coversField(read, field)),
  );
  if (changed.length === 0) return findings;

  if (ctx.isUsageUnclear) {
    const text = `The use of the response could not be followed completely, and ${changesText(changed)}`;
    return [finding('unknown', ctx.isTouched, text)];
  }
  const hidden = changed.filter((field) =>
    call.untraced?.some((path) => isRelated(pathText(path), field)),
  );
  // The declared type vouches for code that cannot be seen: it can only use what the type lists.
  const undeclared = hidden.filter((field) => declaredState(call, field) === 'unknown');
  if (undeclared.length > 0) {
    const text = `${changesText(undeclared, true)}, and the response is also used by code that could not be followed`;
    return [finding('unknown', ctx.isTouched, text)];
  }
  const optional = hidden.filter((field) => declaredState(call, field) === 'optional');
  if (optional.length > 0) {
    const text = `${changesText(optional, true)}; the declared type allows for that, but the response is also used by code that could not be followed`;
    return [...findings, finding('warning', false, text)];
  }

  if (call.expected !== undefined && !viewOf([call.expected]).unknown) return findings;
  if (reads.length === 0) {
    const text = `No read of the response was found, but ${changesText(changed)}`;
    return [...findings, finding('warning', false, text)];
  }
  // A value that is passed on as a whole may have its fields read where they cannot be seen.
  const whole = reads.filter((leaf) => !reads.some((other) => other.startsWith(`${leaf}.`)));
  const below = changed.filter((field) => whole.some((leaf) => field.startsWith(`${leaf}.`)));
  if (below.length === 0) return findings;
  const text = `No direct read of them was found, but ${changesText(below)}`;
  return [...findings, finding('warning', false, text)];
}

/** Says what the edited code may need from the response without any trace of it. */
function unseenNeeds(
  call: ConsumerCall,
  uses: ReadonlyMap<string, FieldUse>,
  ctx: LinkContext,
): string | undefined {
  const untraced = newlyUntraced(call, ctx);
  if (untraced.length > 0)
    return `This pull request passes ${listText(untraced)} to code that could not be followed, so the fields needed there are not known`;
  const isBlind =
    ctx.isConsumerChanged &&
    uses.size === 0 &&
    call.untraced?.some((path) => path.length === 0) &&
    declaredState(call, ROOT) === 'unknown';
  return isBlind
    ? 'This pull request edits code whose use of the response could not be followed, so the fields needed there are not known'
    : undefined;
}

/** Parts of the response that lead into unknown code since this pull request. */
function newlyUntraced(call: ConsumerCall, ctx: LinkContext): string[] {
  if (!ctx.isConsumerChanged || ctx.known.untraced.has(readKey([]))) return [];
  return (call.untraced ?? [])
    .filter((path) => !ctx.known.untraced.has(readKey(path)))
    .filter((path) => declaredState(call, pathText(path)) === 'unknown')
    .filter((path) => {
      // A text or a number has no further fields that anything could need.
      const { state, steps } = followPath(ctx.head.response, path);
      const view = steps.at(-1)!.view;
      return (
        state !== 'missing' && (view.unknown || view.kinds.has('object') || view.kinds.has('array'))
      );
    })
    .map((path) => subject(pathText(path)));
}

/** `missing`: the declared type does not know the field, so code typed against it cannot use it. */
function declaredState(call: ConsumerCall, field: string) {
  if (call.expected === undefined) return 'unknown';
  const path = field === ROOT ? [] : field.split('.');
  const { state, steps } = followPath(call.expected, path);
  return state === 'present' && steps.at(-1)!.view.unknown ? 'unknown' : state;
}

const changesText = (fields: readonly string[], startsSentence = false) =>
  `${listText(fields.map((f) => subject(f, startsSentence)))} ${fields.length === 1 ? 'was' : 'were'} removed or changed`;

const riskyFields = (diff: ShapeDiff): string[] => [
  ...new Set([
    ...diff.removedFields,
    ...diff.typeChanges.filter((t) => t.effect === 'may_break').map((t) => t.field),
  ]),
];

/** The read goes to or through the changed field, so it has been judged already. */
const coversField = (read: string, field: string) =>
  field === ROOT || read === field || read.startsWith(`${field}.`);

const isRelated = (a: string, b: string) =>
  a === ROOT || b === ROOT || a === b || a.startsWith(`${b}.`) || b.startsWith(`${a}.`);
