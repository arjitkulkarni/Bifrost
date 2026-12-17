import ts from 'typescript6';
import {
  enclosingFunction,
  isFunctionNode,
  memberAccess,
  propertyNameText,
  walk,
  type FunctionNode,
} from './ast';
import { Env, type Value } from './valueTypes';

/**
 * Values held by class instances: methods, property initialisers, constructor parameter properties,
 * `this.x = …` assignments and inherited members. Controllers, services and API client classes
 * all keep the things we look for (handlers, base URLs, HTTP clients) in one of these places.
 */

/** What class lookups need from the resolver. An interface keeps the two files free of a cycle. */
export interface ValueWalker {
  follow(expr: ts.Expression, env: Env | undefined, depth: number): Value[];
  fromDeclaration(node: ts.Declaration, env: Env | undefined, depth: number): Value[];
  bind(fn: FunctionNode, args: readonly ts.Expression[], callerEnv?: Env, closure?: Env): Env;
}

const MAX_INHERITANCE_DEPTH = 28;

/** A member of a class. `self` is the `new X(…)` whose arguments fill the constructor parameters. */
export function classMember(
  walker: ValueWalker,
  node: ts.ClassLikeDeclaration,
  name: string,
  self: Value | undefined,
  depth: number,
): Value[] {
  const env = self ? instanceEnv(walker, node, self) : undefined;
  for (const member of node.members) {
    if (member.name === undefined || propertyNameText(member.name as ts.PropertyName) !== name)
      continue;
    if (ts.isPropertyDeclaration(member)) return fromClassProperty(walker, member, env, depth + 1);
    if (isFunctionNode(member) && member.body) return [{ node: member, ...(env ? { env } : {}) }];
  }
  const constructor = node.members.find(ts.isConstructorDeclaration);
  const parameter = constructor?.parameters.find(
    (p) => ts.isIdentifier(p.name) && p.name.text === name,
  );
  if (parameter && ts.getModifiers(parameter)?.length)
    return walker.fromDeclaration(parameter, env, depth + 1);
  const parent = node.heritageClauses?.find((h) => h.token === ts.SyntaxKind.ExtendsKeyword)
    ?.types[0];
  if (!parent || depth > MAX_INHERITANCE_DEPTH) return [];
  return walker
    .follow(parent.expression, undefined, depth + 1)
    .flatMap((v) =>
      ts.isClassLike(v.node) ? classMember(walker, v.node, name, undefined, depth + 2) : [],
    );
}

function instanceEnv(walker: ValueWalker, node: ts.ClassLikeDeclaration, self: Value): Env {
  const constructor = node.members.find(ts.isConstructorDeclaration);
  const args = ts.isNewExpression(self.node) ? (self.node.arguments ?? []) : [];
  const bound = constructor ? walker.bind(constructor, [...args], self.env) : undefined;
  return new Env(new Map(), bound, self);
}

export function fromClassProperty(
  walker: ValueWalker,
  node: ts.PropertyDeclaration,
  env: Env | undefined,
  depth: number,
): Value[] {
  if (node.initializer) return walker.follow(node.initializer, env, depth);
  const name = propertyNameText(node.name);
  const constructor = node.parent.members.find(ts.isConstructorDeclaration);
  const assigned: ts.Expression[] = [];
  if (constructor?.body && name !== undefined) {
    walk(constructor.body, (inner) => {
      if (!ts.isBinaryExpression(inner) || inner.operatorToken.kind !== ts.SyntaxKind.EqualsToken)
        return;
      const access = memberAccess(inner.left);
      if (access?.name === name && access.target.kind === ts.SyntaxKind.ThisKeyword)
        assigned.push(inner.right);
    });
  }
  return assigned.flatMap((expr) => walker.follow(expr, env, depth + 1));
}

/** The class a `this` expression refers to, looking through arrow functions. */
export function enclosingClass(node: ts.Node): ts.ClassLikeDeclaration | undefined {
  let fn = enclosingFunction(node);
  while (fn && ts.isArrowFunction(fn)) fn = enclosingFunction(fn);
  return fn && ts.isClassLike(fn.parent) ? fn.parent : undefined;
}
