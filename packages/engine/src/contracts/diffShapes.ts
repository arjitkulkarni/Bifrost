/**
 * Structural difference between two response shapes, as dot paths. Arrays are not written into
 * paths (`items.name`), matching how consumers' field reads are recorded.
 */
import type { Shape } from '@bifrost/shared';
import { compareText } from '../checks/common';
import { compareTypes, isSameType } from './compatibility';
import { findRenames, type Rename } from './renames';
import {
  describeShape,
  fieldNames,
  fieldOf,
  viewOf,
  type FieldView,
  type ShapeView,
} from './shapeView';

/** Name of the response itself in field lists. */
export const ROOT = '(root)';

/** Whether code written for the old type can be affected by the new one. */
export type ChangeEffect = 'may_break' | 'compatible' | 'undetermined';

export interface ShapeTypeChange {
  field: string;
  from: string;
  to: string;
  effect: ChangeEffect;
}

export interface ShapeDiff {
  removedFields: string[];
  addedFields: string[];
  typeChanges: ShapeTypeChange[];
  possibleRenames: Rename[];
}

/** Far above anything extraction produces; they stop hand-made or cyclic shapes. */
const MAX_FIELDS = 20_000;
const MAX_DEPTH = 64;
const MAX_SHOWN_OPTIONS = 50;

export const pathText = (path: readonly string[]): string =>
  path.length === 0 ? ROOT : path.join('.');

export const isEmptyDiff = (d: ShapeDiff): boolean =>
  d.removedFields.length + d.addedFields.length + d.typeChanges.length === 0;

interface Walk {
  diff: ShapeDiff;
  budget: number;
}

export function diffShapes(base: Shape | undefined, head: Shape | undefined): ShapeDiff {
  const diff: ShapeDiff = {
    removedFields: [],
    addedFields: [],
    typeChanges: [],
    possibleRenames: [],
  };
  const walk: Walk = { diff, budget: MAX_FIELDS };
  const root = (shape: Shape | undefined): FieldView => ({
    view: viewOf([shape]),
    optional: false,
    isDeclaredOptional: false,
    shape: shape ?? { kind: 'unknown' },
  });
  diffField(walk, root(base), root(head), [], 0);

  diff.removedFields.sort(compareText);
  diff.addedFields.sort(compareText);
  diff.typeChanges.sort((a, b) => compareText(a.field, b.field) || compareText(a.from, b.from));
  diff.possibleRenames.sort((a, b) => compareText(a.from, b.from) || compareText(a.to, b.to));
  return diff;
}

function diffField(
  walk: Walk,
  base: FieldView,
  head: FieldView,
  path: string[],
  arrayDepth: number,
): void {
  // The same object on both sides: repositories that the pull request does not touch share models.
  if (base.shape === head.shape && base.optional === head.optional) return;
  walk.budget -= 1;
  if (walk.budget < 0 || path.length + arrayDepth > MAX_DEPTH) {
    if (walk.budget >= -1) addTypeChange(walk, path, 'unknown', 'unknown', 'undetermined');
    return;
  }
  if (!isSameType(base.view, head.view) || base.optional !== head.optional) {
    const effect = head.optional && !base.optional ? 'may_break' : effectOf(base.view, head.view);
    addTypeChange(walk, path, typeText(base, arrayDepth), typeText(head, arrayDepth), effect);
  }
  if (base.view.unknown || head.view.unknown) return;
  if (base.view.elements.length > 0 && head.view.elements.length > 0) {
    diffField(walk, elementOf(base.view), elementOf(head.view), path, arrayDepth + 1);
  }
  if (base.view.objects.length > 0 && head.view.objects.length > 0) {
    diffObjects(walk, base.view, head.view, path);
  }
}

function diffObjects(walk: Walk, base: ShapeView, head: ShapeView, path: string[]): void {
  const removed: Array<{ name: string; shape: Shape }> = [];
  const added: Array<{ name: string; shape: Shape }> = [];
  const headNames = new Set(fieldNames(head));
  const baseNames = new Set(fieldNames(base));

  for (const name of baseNames) {
    const before = fieldOf(base, name)!;
    if (headNames.has(name)) diffField(walk, before, fieldOf(head, name)!, [...path, name], 0);
    else removed.push({ name, shape: before.shape });
  }
  for (const name of headNames) {
    if (!baseNames.has(name)) added.push({ name, shape: fieldOf(head, name)!.shape });
  }

  const full = (name: string) => pathText([...path, name]);
  walk.diff.removedFields.push(...removed.map((f) => full(f.name)));
  walk.diff.addedFields.push(...added.map((f) => full(f.name)));
  walk.diff.possibleRenames.push(
    ...findRenames(removed, added).map((r) => ({ from: full(r.from), to: full(r.to) })),
  );
}

const elementOf = (view: ShapeView): FieldView => ({
  view: viewOf(view.elements),
  optional: false,
  isDeclaredOptional: false,
  shape: view.elements.length === 1 ? view.elements[0]! : { kind: 'union', options: view.elements },
});

function typeText(field: FieldView, arrayDepth: number): string {
  // Variants often declare the same type for a field; it is shown once.
  const options = field.shape.kind === 'union' ? (field.shape.options ?? []) : [field.shape];
  const isMany = options.length > 1 && options.length <= MAX_SHOWN_OPTIONS;
  const text = isMany
    ? [...new Set(options.map(describeShape))].join(' | ')
    : describeShape(field.shape);
  const isUnion = text.includes(' | ') && field.shape.kind === 'union';
  const item = arrayDepth > 0 && isUnion ? `(${text})` : text;
  return `${item}${'[]'.repeat(arrayDepth)}${field.optional ? ' | undefined' : ''}`;
}

function effectOf(base: ShapeView, head: ShapeView): ChangeEffect {
  const result = compareTypes(base, head);
  if (result === 'unknown') return 'undetermined';
  return result === 'compatible' ? 'compatible' : 'may_break';
}

function addTypeChange(
  walk: Walk,
  path: string[],
  from: string,
  to: string,
  effect: ChangeEffect,
): void {
  walk.diff.typeChanges.push({ field: pathText(path), from, to, effect });
}
