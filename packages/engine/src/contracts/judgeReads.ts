/**
 * Judges the fields that consumer code reads.
 *
 * A break needs two facts: the head response provably lacks the field (or has a type that shares
 * nothing with the old one), and this pull request caused it. Problems that were already there in
 * the base are reported as such and never blamed on the change.
 */
import type { Shape } from '@bifrost/shared';
import { listText } from '../checks/common';
import type { ConsumerCall } from '../types';
import { compareTypes, type Compatibility } from './compatibility';
import { pathText, ROOT, type ShapeDiff } from './diffShapes';
import type { IndexedEndpoint } from './endpoints';
import type { Finding } from './findings';
import { followPath, type PathResult, type PathStep } from './readPath';
import {
  isFailureField,
  isGuarded,
  isReturned,
  locationsOf,
  readKey,
  type FieldUse,
  type Place,
} from './uses';

export interface LinkContext {
  /** Undefined when the pull request adds the endpoint. */
  base: IndexedEndpoint | undefined;
  head: IndexedEndpoint;
  /** Difference between the two responses; undefined without a base. */
  diff: ShapeDiff | undefined;
  /** The pull request edited code that produces the response. */
  isTouched: boolean;
  /** The pull request edited the code of this consumer. */
  isConsumerChanged: boolean;
  /** What the consumer's repository already expected of this endpoint before the pull request. */
  known: {
    reads: ReadonlySet<string>;
    expected: readonly Shape[];
    untraced: ReadonlySet<string>;
  };
  /** Extraction could not follow everything that the consumer does with the response. */
  isUsageUnclear: boolean;
}

/** Field names are case-sensitive, so only the words for the response itself adapt to the sentence. */
export const subject = (field: string, startsSentence = false): string =>
  field === ROOT ? `${startsSentence ? 'The' : 'the'} response` : field;

type Verdict = Pick<Finding, 'status' | 'severity' | 'text'> & Partial<Finding>;

export function judgeReads(
  call: ConsumerCall,
  uses: ReadonlyMap<string, FieldUse>,
  ctx: LinkContext,
): Finding[] {
  return [...uses.values()].flatMap((use) => judgeRead(use, uses, call.expected, ctx));
}

function judgeRead(
  own: FieldUse,
  uses: ReadonlyMap<string, FieldUse>,
  expected: Shape | undefined,
  ctx: LinkContext,
): Finding[] {
  const { path } = own;
  const now = followPath(ctx.head.response, path);
  const before = ctx.base && followPath(ctx.base.response, path);
  const isNew = !ctx.known.reads.has(readKey(path));
  const finding = (f: Verdict): Finding => ({
    required: f.status === 'failed',
    field: now.field,
    basis: 'read',
    problem: 'other',
    locations: locationsOf(own),
    ...f,
  });

  if (now.state === 'unknown') {
    const wasKnown = before !== undefined && before.state !== 'unknown';
    const text = wasKnown
      ? `It can no longer be determined whether the response contains ${now.field}`
      : `It could not be determined whether the response contains ${now.field}`;
    return [
      finding({
        status: 'unknown',
        severity: wasKnown ? 'high' : 'medium',
        required: wasKnown,
        text,
      }),
    ];
  }
  const declared = expected && followPath(expected, path);
  if (now.state === 'missing') {
    if (now.isBelowNull && couldBeNull(now.steps.length - 1, before, declared)) return [];
    // `page.meta.total` is missing because `meta` is; how the code copes with that decides.
    const use = uses.get(readKey(path.slice(0, now.steps.length))) ?? own;
    const verdict = judgeMissing(use, now.field, before, declared, isNew, ctx);
    return verdict ? [finding({ problem: 'missing', ...verdict })] : [];
  }

  const findings = judgeSteps(now, before, declared, isNew, ctx).map(finding);
  if (
    now.state === 'optional' &&
    before?.state === 'present' &&
    declared?.state !== 'optional' &&
    !isGuarded(own) &&
    !isNew
  ) {
    findings.push(
      finding({
        status: 'warning',
        severity: 'medium',
        text: `${now.field} is not always part of the response any more`,
      }),
    );
  }
  return findings;
}

/** The object at this step was allowed to be null, so the reader had to check for it already. */
const couldBeNull = (
  step: number,
  before: PathResult | undefined,
  declared: PathResult | undefined,
): boolean =>
  [before, declared].some((p) => p?.steps[step]?.view.nullable === true || p?.isBelowNull);

/** Undefined when the code works without the field. */
function judgeMissing(
  use: FieldUse,
  field: string,
  before: PathResult | undefined,
  declared: PathResult | undefined,
  isNew: boolean,
  ctx: LinkContext,
): Verdict | undefined {
  const wasReturned = before?.state === 'present' || before?.state === 'optional';
  const isForFailures =
    isFailureField(ctx.head, use.path) || isReturned(ctx.base?.errorResponse, use.path);
  if (!wasReturned && before?.state !== 'unknown' && isForFailures) return undefined;

  // What each place can use instead, as far as the endpoint always returns it.
  const own = use.places.filter((p) => !p.isShared);
  const available = own.map((p) =>
    (p.alternatives ?? []).filter((f) => isAlwaysFilled(followPath(ctx.head.response, f))),
  );
  if (available.every((fields) => fields.length > 0)) {
    const isReplaced = available.every((fields) =>
      fields.some((f) => !isReturned(ctx.base?.response, f)),
    );
    if (!wasReturned || isReplaced) return undefined;
    const others = listText([...new Set(available.flat().map(pathText))]);
    return {
      status: 'warning',
      severity: 'medium',
      text: `${field} is no longer part of the response; the code uses ${others} instead`,
    };
  }

  const relying = own.filter((_, i) => available[i]!.length === 0);
  const broken = {
    status: 'failed',
    severity: 'critical',
    locations: citedPlaces(use, relying).map((p) => p.location),
  } as const;
  if (before === undefined) return { ...broken, text: `The new endpoint does not return ${field}` };
  if (wasReturned) {
    const isRenamed = ctx.diff?.possibleRenames.some((r) => r.from === field) ?? false;
    const isTyped = declared !== undefined && declared.state !== 'unknown';
    const isExpected = isTyped ? declared.state === 'optional' : isGuarded(use);
    if (before.state === 'optional' && before.isDeclaredOptional && isExpected && !isRenamed) {
      const text = `${field} is no longer part of the response; it was optional, and the code allows for its absence`;
      return { status: 'warning', severity: 'medium', text };
    }
    return { ...broken, text: `${field} is no longer part of the response` };
  }
  if (isNew)
    return {
      ...broken,
      text: `This pull request starts reading ${field}, which the endpoint does not return`,
    };
  if (before.state === 'missing') {
    const text = `${field} was already missing from the response before this pull request`;
    return { status: 'warning', severity: 'medium', text };
  }
  return {
    status: 'unknown',
    severity: 'high',
    required: ctx.isTouched,
    text: `${field} is not part of the response, but the previous response could not be determined`,
  };
}

/** `user.nickname ?? user.name` needs the name whenever the nickname may be null. */
const isAlwaysFilled = ({ state, steps }: PathResult): boolean =>
  state === 'present' && steps.slice(1).every((step) => !step.view.nullable);

/** The places that rely on the field; those that cope without it are no proof of a break. */
const citedPlaces = (use: FieldUse, relying: readonly Place[]): Place[] =>
  relying.length === use.places.filter((p) => !p.isShared).length
    ? use.places
    : use.places.filter((p) => relying.includes(p));

/** Compares the type at every step of the path, so that `user` turning into a list is noticed too. */
function judgeSteps(
  now: PathResult,
  before: PathResult | undefined,
  declared: PathResult | undefined,
  isNew: boolean,
  ctx: LinkContext,
): Verdict[] {
  for (const [i, step] of now.steps.entries()) {
    const verdict = judgeStep(step, before?.steps[i], declared?.steps[i], isNew, ctx);
    if (verdict) return [{ field: step.field, problem: 'type', ...verdict }];
  }
  return [];
}

export const SOFT_CHANGE_TEXT: Partial<Record<Compatibility, string>> = {
  nullable: 'may be null now',
  always_null: 'is always null now',
  widened: 'can have a further type now',
  new_values: 'can have values now that it did not have before',
};

function judgeStep(
  now: PathStep,
  before: PathStep | undefined,
  declared: PathStep | undefined,
  isNew: boolean,
  ctx: LinkContext,
): Verdict | undefined {
  const name = subject(now.field);
  const toDeclared = declared ? compareTypes(declared.view, now.view) : 'unknown';
  // The consumer already says that it handles what the endpoint sends.
  if (toDeclared === 'compatible') return undefined;
  if (now.view.unknown && before && !before.view.unknown && !isNew) {
    const text = `The type of ${name} can no longer be determined`;
    return { status: 'unknown', severity: 'high', required: true, text };
  }
  const change = before ? compareTypes(before.view, now.view) : 'unknown';

  if (change === 'incompatible' && !isNew) {
    // Without a declared type an edited consumer may have been adapted to the new type.
    if (toDeclared === 'unknown' && ctx.isConsumerChanged) {
      const text = `The type of ${name} changed together with the code that reads it; check that they agree`;
      return { status: 'warning', severity: 'medium', text };
    }
    return {
      status: 'failed',
      severity: 'critical',
      text: `The type of ${name} changed incompatibly`,
    };
  }
  if (toDeclared === 'incompatible') {
    const wasDeclared = !isNew && !ctx.isConsumerChanged;
    const text = `The consumer declares another type for ${name} than the endpoint returns`;
    return {
      status: 'warning',
      severity: 'medium',
      text: wasDeclared && change === 'compatible' ? `${text}, as before this pull request` : text,
    };
  }
  const soft = SOFT_CHANGE_TEXT[change];
  if (soft !== undefined && !isNew)
    return { status: 'warning', severity: 'medium', text: `${subject(now.field, true)} ${soft}` };
  if (toDeclared === 'nullable' && isNew) {
    const text = `This pull request starts reading ${name}, which may be null although its declared type excludes it`;
    return { status: 'warning', severity: 'medium', text };
  }
  return undefined;
}
