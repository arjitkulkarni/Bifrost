/**
 * Follows one field path through a response shape and reports what stands at every step.
 */
import type { Shape, SourceLocation } from '@bifrost/shared';
import { pathText } from './diffShapes';
import { fieldOf, unwrapArrays, viewOf, type ShapeView } from './shapeView';

export interface PathStep {
  /** Dot path of this step; the first step is the response itself. */
  field: string;
  /** Before looking through arrays, so that object ↔ array changes stay visible. */
  view: ShapeView;
  location?: SourceLocation;
}

export interface PathResult {
  /** `optional`: present in some responses only. `unknown`: the shape does not say. */
  state: 'present' | 'optional' | 'missing' | 'unknown';
  /** Where the walk ended: the missing or unknown field, or the full path. */
  field: string;
  steps: PathStep[];
  /** A step is declared optional, as opposed to existing in some variants of the response only. */
  isDeclaredOptional: boolean;
  /** The field is missing because the object that would hold it is always null. */
  isBelowNull: boolean;
}

/**
 * Members of JavaScript's own values. `items.length` or `name.trim` reads no response field, and
 * treating it as one would report a break that does not exist.
 */
const BUILT_IN: ReadonlyArray<
  [kind: 'array' | 'string' | 'number' | 'boolean', prototype: object]
> = [
  ['array', Array.prototype],
  ['string', String.prototype],
  ['number', Number.prototype],
  ['boolean', Boolean.prototype],
];

const isBuiltIn = (view: ShapeView, name: string): boolean =>
  BUILT_IN.some(([kind, prototype]) => view.kinds.has(kind) && Object.hasOwn(prototype, name));

export function followPath(root: Shape | undefined, path: readonly string[]): PathResult {
  const steps: PathStep[] = [{ field: pathText([]), view: viewOf([root]) }];
  let isOptional = false;
  let isDeclaredOptional = false;
  const end = (state: PathResult['state'], field: string, isBelowNull = false): PathResult => ({
    state,
    field,
    steps,
    isDeclaredOptional,
    isBelowNull,
  });

  for (let i = 0; i < path.length; i += 1) {
    const name = path[i]!;
    const at = steps[steps.length - 1]!.view;
    const view = unwrapArrays(at);
    const found = fieldOf(view, name);
    const field = pathText(path.slice(0, i + 1));
    if (!found) {
      if (view.unknown) return end('unknown', field);
      if (isBuiltIn(at, name) || isBuiltIn(view, name)) break;
      return end('missing', field, view.nullable && view.kinds.size === 0);
    }
    // A variant without the field, or one that could not be determined, leaves it uncertain.
    const hasOtherKinds = [...view.kinds].some((k) => k !== 'object');
    isOptional ||= found.optional || hasOtherKinds || view.unknown;
    isDeclaredOptional ||= found.isDeclaredOptional;
    steps.push({
      field,
      view: found.view,
      ...(found.location ? { location: found.location } : {}),
    });
  }
  return end(isOptional ? 'optional' : 'present', pathText(path));
}
