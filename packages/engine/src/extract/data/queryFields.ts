import ts from 'typescript6';
import { propertyNameText } from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { TemplateEvaluator } from '../core/templates';
import type { Env } from '../core/values';

/** Reads field names out of MongoDB filters, projections, updates, documents and pipelines. */

const MAX_DEPTH = 8;
/** Operators that contain field names. The others (`$gt`, `$in`, …) contain values. */
const CONTAINERS = new Set([
  ...[
    '$and',
    '$or',
    '$nor',
    '$set',
    '$unset',
    '$inc',
    '$push',
    '$pull',
    '$addToSet',
    '$setOnInsert',
    '$rename',
  ],
  ...['$min', '$max', '$mul', '$currentDate', '$pop', '$addFields'],
]);

export function fieldNames(
  ctx: ExtractContext,
  expr: ts.Expression,
  env: Env | undefined,
  out: Set<string>,
  depth = 0,
): void {
  if (depth > MAX_DEPTH) return;
  for (const { node, env: scope } of ctx.values.resolve(expr, env)) {
    if (ts.isArrayLiteralExpression(node)) {
      for (const e of node.elements)
        if (!ts.isSpreadElement(e)) fieldNames(ctx, e, scope, out, depth + 1);
    }
    if (!ts.isObjectLiteralExpression(node)) continue;
    for (const property of node.properties) {
      if (ts.isSpreadAssignment(property)) {
        fieldNames(ctx, property.expression, scope, out, depth + 1);
        continue;
      }
      const key = propertyNameText(property.name);
      if (key === undefined) continue;
      if (!key.startsWith('$')) out.add(key);
      else if (CONTAINERS.has(key) && ts.isPropertyAssignment(property)) {
        fieldNames(ctx, property.initializer, scope, out, depth + 1);
      }
    }
  }
}

/** `select('name -email')`, `sort('-createdAt')`, `distinct('email')`. */
export function fieldWords(
  templates: TemplateEvaluator,
  expr: ts.Expression,
  out: Set<string>,
): void {
  for (const text of templates.constants(expr) ?? []) {
    for (const word of text.split(/\s+/)) {
      const name = word.replace(/^[-+]/, '');
      if (/^[A-Za-z_$][\w$.]*$/.test(name)) out.add(name);
    }
  }
}

export interface PipelineUse {
  fields: Set<string>;
  /** Other collections that are joined or written: `$lookup`, `$unionWith`, `$out`, `$merge`. */
  collections: Array<{ name: string; mode: 'read' | 'write'; node: ts.Node; fields: string[] }>;
}

const JOINS = new Map<string, 'read' | 'write'>([
  ['$lookup', 'read'],
  ['$graphLookup', 'read'],
  ['$unionWith', 'read'],
  ['$out', 'write'],
  ['$merge', 'write'],
]);
/** After these stages names refer to computed values instead of stored fields. */
const RESHAPING = new Set([
  '$group',
  '$project',
  '$replaceRoot',
  '$replaceWith',
  '$facet',
  '$bucket',
  '$sortByCount',
]);

export function pipelineUse(ctx: ExtractContext, expr: ts.Expression): PipelineUse {
  const use: PipelineUse = { fields: new Set(), collections: [] };
  let isReshaped = false;
  for (const list of ctx.values.resolve(expr)) {
    if (!ts.isArrayLiteralExpression(list.node)) continue;
    for (const element of list.node.elements) {
      const stage = ctx.values.resolve(element, list.env)[0];
      const property =
        stage && ts.isObjectLiteralExpression(stage.node) ? stage.node.properties[0] : undefined;
      if (!property || !ts.isPropertyAssignment(property)) continue;
      const name = propertyNameText(property.name) ?? '';
      const mode = JOINS.get(name);
      if (mode) {
        joinedCollection(ctx, property, mode, stage!.env, use);
        continue;
      }
      if (isReshaped) continue;
      if (name === '$match' || name === '$sort')
        fieldNames(ctx, property.initializer, stage!.env, use.fields);
      fieldReferences(property.initializer, use.fields);
      isReshaped = RESHAPING.has(name);
    }
  }
  return use;
}

function joinedCollection(
  ctx: ExtractContext,
  stage: ts.PropertyAssignment,
  mode: 'read' | 'write',
  env: Env | undefined,
  use: PipelineUse,
): void {
  const value = ctx.values.resolve(stage.initializer, env)[0];
  if (!value) return;
  const text = (name: string): string | undefined => {
    const found = ctx.values
      .member(value, name)
      .find((v) => ts.isStringLiteralLike(v.node) && !v.absent);
    return found ? (found.node as ts.StringLiteralLike).text : undefined;
  };
  const local = text('localField');
  if (local) use.fields.add(local);
  const name = ts.isStringLiteralLike(value.node)
    ? value.node.text
    : (text('from') ?? text('coll') ?? text('into'));
  const foreign = text('foreignField');
  if (name) use.collections.push({ name, mode, node: stage, fields: foreign ? [foreign] : [] });
}

/** `"$price"` inside expressions; `"$$ROOT"` and friends are variables. */
function fieldReferences(node: ts.Node, out: Set<string>): void {
  const stack: ts.Node[] = [node];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (ts.isStringLiteralLike(current) && /^\$[A-Za-z_][\w.]*$/.test(current.text))
      out.add(current.text.slice(1));
    ts.forEachChild(current, (child) => {
      stack.push(child);
    });
  }
}
