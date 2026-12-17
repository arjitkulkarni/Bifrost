/**
 * Judges what only the consumer's declared response type asks for.
 *
 * A declared field that the pull request removes is a failure, because code typed against it is
 * allowed to rely on it. Other differences between the declared type and the endpoint are drift:
 * worth a warning, but no proof that anything breaks.
 */
import type { ConsumerCall } from '../types';
import { compareTypes } from './compatibility';
import { pathText, ROOT } from './diffShapes';
import type { Finding } from './findings';
import type { LinkContext } from './judgeReads';
import { followPath } from './readPath';
import {
  fieldNames,
  fieldOf,
  unwrapArrays,
  viewOf,
  type FieldView,
  type ShapeView,
} from './shapeView';
import { isFailureField, readKey, type FieldUse } from './uses';

const MAX_DEPTH = 20;
const MAX_FIELDS = 5_000;

export function judgeDeclared(
  call: ConsumerCall,
  uses: ReadonlyMap<string, FieldUse>,
  ctx: LinkContext,
): Finding[] {
  const root = viewOf([call.expected]);
  if (call.expected === undefined || root.unknown) return [];

  const findings: Finding[] = [];
  const read = new Set<string>();
  for (const { path } of uses.values()) {
    for (let i = 1; i <= path.length; i += 1) read.add(readKey(path.slice(0, i)));
  }
  const add = (
    f: Pick<Finding, 'status' | 'severity' | 'field' | 'problem' | 'text'> & Partial<Finding>,
  ) =>
    findings.push({
      required: f.status === 'failed',
      basis: 'declared_type',
      locations: [call.location],
      ...f,
    });

  if (uses.size === 0) judgeContainer(root, ctx, add);

  let budget = MAX_FIELDS;
  const walk = (view: ShapeView, path: string[]): void => {
    if (path.length >= MAX_DEPTH) return;
    const objects = unwrapArrays(view);
    for (const name of fieldNames(objects)) {
      budget -= 1;
      if (budget < 0) return;
      const field = fieldOf(objects, name)!;
      const at = [...path, name];
      // Fields below a missing one are not reported again: the missing one explains them.
      const isPresent = read.has(readKey(at))
        ? /^(?:present|optional)$/.test(followPath(ctx.head.response, at).state)
        : judgeField(field, at, ctx, add);
      if (isPresent) walk(field.view, at);
    }
  };
  walk(root, []);
  if (budget < 0) {
    const text = 'The declared response type is too large to be compared completely';
    add({ status: 'unknown', severity: 'medium', field: ROOT, problem: 'other', text });
  }
  return findings;
}

type Add = (
  f: Pick<Finding, 'status' | 'severity' | 'field' | 'problem' | 'text'> & Partial<Finding>,
) => void;

/** A list that became an object, or the reverse, breaks every use even if no read was recorded. */
function judgeContainer(root: ShapeView, ctx: LinkContext, add: Add): void {
  const now = viewOf([ctx.head.response]);
  if (compareTypes(root, now) !== 'incompatible') return;
  const isCaused = ctx.base && compareTypes(viewOf([ctx.base.response]), now) === 'incompatible';
  add(
    isCaused
      ? {
          status: 'failed',
          severity: 'high',
          field: ROOT,
          problem: 'type',
          text: 'The type of the response changed incompatibly',
        }
      : {
          status: 'warning',
          severity: 'medium',
          field: ROOT,
          problem: 'type',
          text: 'The consumer declares another type for the response than the endpoint returns',
        },
  );
}

/** Returns true when the field exists, so that its own fields can be judged as well. */
function judgeField(field: FieldView, path: string[], ctx: LinkContext, add: Add): boolean {
  const now = followPath(ctx.head.response, path);
  const before = ctx.base && followPath(ctx.base.response, path);
  const name = pathText(path);
  // Below an object that is always null, the object itself has been judged.
  if (now.state === 'unknown' || now.isBelowNull) return false;

  if (now.state === 'missing') {
    const isOnlyForFailures = before?.state === 'missing' && isFailureField(ctx.head, path);
    if (!field.optional && !isOnlyForFailures)
      add({
        field: name,
        problem: 'missing',
        ...judgeMissingField(name, path, before?.state, ctx),
      });
    return false;
  }
  const wasAlways = before?.state === 'present';
  if (now.state === 'optional' && wasAlways && !field.optional) {
    const text = `${name} is not always part of the response any more; the declared type expects it, but no read was found`;
    add({ status: 'warning', severity: 'low', field: name, problem: 'other', text });
  }
  const nowView = now.steps[now.steps.length - 1]!.view;
  if (compareTypes(field.view, nowView) === 'incompatible') {
    const old =
      before?.state === 'present' || before?.state === 'optional'
        ? before.steps[path.length]
        : undefined;
    const isCaused = old !== undefined && compareTypes(old.view, nowView) === 'incompatible';
    const text = isCaused
      ? `The type of ${name} changed and no longer matches the declared type; no read was found`
      : `The consumer declares another type for ${name} than the endpoint returns; no read was found`;
    add({
      status: 'warning',
      severity: isCaused ? 'medium' : 'low',
      field: name,
      problem: 'type',
      text,
    });
  }
  return true;
}

function judgeMissingField(
  name: string,
  path: string[],
  before: 'present' | 'optional' | 'missing' | 'unknown' | undefined,
  ctx: LinkContext,
): Pick<Finding, 'status' | 'severity' | 'text'> & Partial<Finding> {
  if (before === 'present' || before === 'optional') {
    const text = `${name} is no longer part of the response, and the consumer's declared type requires it`;
    return { status: 'failed', severity: 'high', text };
  }
  if (before === 'unknown') {
    return {
      status: 'unknown',
      severity: 'medium',
      required: ctx.isTouched,
      text: `${name} is declared by the consumer but not returned, and the previous response could not be determined`,
    };
  }
  const wasDeclared = ctx.known.expected.some((e) => followPath(e, path).state === 'present');
  return wasDeclared && before === 'missing'
    ? {
        status: 'warning',
        severity: 'low',
        text: `The declared type already required ${name} before this pull request, and the endpoint did not return it then either`,
      }
    : {
        status: 'warning',
        severity: 'medium',
        text: `The declared type requires ${name}, which the endpoint does not return`,
      };
}
