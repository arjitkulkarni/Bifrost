import ts from 'typescript6';
import {
  isWriteTarget,
  memberAccess,
  propertyNameText,
  returnedExpressions,
  unwrap,
  walk,
  type FunctionNode,
} from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { Value } from '../core/values';

/**
 * Axios response interceptors decide what a request resolves to: `(res) => res.data` hands the body
 * to every caller, and a conversion of key names makes the fields of the callers differ from those
 * of the API.
 */

export type Interception =
  /** The body, or the part of it that these property names lead to. */
  | { kind: 'body'; inside: ts.Node[] }
  /** Something built from the body in a way that is not analysed. */
  | { kind: 'transformed' };

/** Names that lead from what the interceptor receives to what it returns; undefined for anything else. */
type Part = ts.Node[] | undefined;

interface Interceptor {
  targets: Value[];
  part: Part;
}

export class Interceptors {
  private known: Interceptor[] | undefined;

  constructor(private readonly ctx: ExtractContext) {}

  /** What the interceptors of this axios instance do; undefined when they leave the response alone. */
  on(instance: ts.Expression): Interception | undefined {
    this.known ??= this.find();
    if (this.known.length === 0) return undefined;
    const values = this.ctx.values.resolve(instance);
    const own = this.known.filter((i) =>
      i.targets.some((t) => values.some((v) => isSameClient(t, v))),
    );
    // Each interceptor receives what the one before it returned.
    const path: ts.Node[] = [];
    for (const { part } of own) {
      if (!part) return { kind: 'transformed' };
      path.push(...part);
    }
    const [first, ...inside] = path;
    if (!first) return undefined;
    return first.getText() === 'data' ? { kind: 'body', inside } : { kind: 'transformed' };
  }

  private find(): Interceptor[] {
    const out: Interceptor[] = [];
    for (const id of this.ctx.index.identifiersNamed('interceptors')) {
      // `http.interceptors.response.use(onSuccess, onError)`
      const interceptors = memberAccess(id.parent);
      const response = id.parent.parent && memberAccess(id.parent.parent);
      const use = response && memberAccess(id.parent.parent.parent);
      const call = use && id.parent.parent.parent.parent;
      if (!interceptors || response?.name !== 'response' || use?.name !== 'use') continue;
      if (!call || !ts.isCallExpression(call)) continue;
      const [onSuccess] = call.arguments;
      if (!onSuccess || isNothing(unwrap(onSuccess))) continue;
      const targets = this.ctx.values.resolve(interceptors.target);
      const functions = this.ctx.values.functionsOf(onSuccess);
      // A function from a package may do anything.
      if (functions.length === 0) out.push({ targets, part: undefined });
      for (const { fn } of functions) out.push({ targets, part: partOf(fn) });
    }
    for (const id of this.ctx.index.identifiersNamed('transformResponse')) {
      // `axios.create({ transformResponse: (text) => camelizeKeys(JSON.parse(text)) })`
      const options = ts.isObjectLiteralElement(id.parent) ? id.parent.parent : undefined;
      const create = options?.parent;
      if (create && ts.isCallExpression(create) && create.arguments.some((a) => a === options))
        out.push({ targets: this.ctx.values.resolve(create), part: undefined });
    }
    return out;
  }
}

const isNothing = (node: ts.Expression): boolean =>
  node.kind === ts.SyntaxKind.NullKeyword || (ts.isIdentifier(node) && node.text === 'undefined');

const isSameClient = (a: Value, b: Value): boolean =>
  a.external && b.external
    ? a.external.module === b.external.module
    : a.node === b.node && !a.external === !b.external;

function partOf(fn: FunctionNode): Part {
  if (changesTheBody(fn)) return undefined;
  let result: ts.Node[] = [];
  for (const returned of returnedExpressions(fn)) {
    const path: ts.Node[] = [];
    let node = unwrap(returned);
    for (let access = memberAccess(node); access; access = memberAccess(node)) {
      path.unshift(access.nameNode);
      node = unwrap(access.target);
    }
    const start = ts.isIdentifier(node) ? startOf(fn, node.text) : undefined;
    if (!start) return undefined;
    path.unshift(...start);
    // `if (res.status === 204) return res;` hands on a response without a body.
    if (path.length === 0) continue;
    // Two different results: which one a caller gets depends on the response.
    if (result.length > 0 && textOf(result) !== textOf(path)) return undefined;
    result = path;
  }
  return result;
}

/** `res.data = camelizeKeys(res.data); return res;` */
function changesTheBody(fn: FunctionNode): boolean {
  const param = fn.parameters[0]?.name;
  let isChanged = false;
  walk(fn, (node) => {
    if (!memberAccess(node) || !isWriteTarget(node)) return !isChanged;
    let first: string | undefined;
    let target = node as ts.Expression;
    for (let access = memberAccess(target); access; access = memberAccess(target)) {
      first = access.name;
      target = unwrap(access.target);
    }
    const isOwn = param && ts.isIdentifier(param) && ts.isIdentifier(target);
    isChanged ||= isOwn === true && target.getText() === param.getText() && first === 'data';
    return !isChanged;
  });
  return isChanged;
}

/** Where a name of the parameter points to: `(res) => …` or `({ data }) => …`. */
function startOf(fn: FunctionNode, name: string): Part {
  const param = fn.parameters[0]?.name;
  if (!param) return undefined;
  if (ts.isIdentifier(param)) return param.text === name ? [] : undefined;
  if (!ts.isObjectBindingPattern(param)) return undefined;
  for (const { name: bound, propertyName, dotDotDotToken } of param.elements) {
    if (dotDotDotToken || !ts.isIdentifier(bound) || bound.text !== name) continue;
    const key = propertyName ?? bound;
    return propertyNameText(key) === undefined ? undefined : [key];
  }
  return undefined;
}

const textOf = (path: readonly ts.Node[]): string => path.map((n) => n.getText()).join('.');
