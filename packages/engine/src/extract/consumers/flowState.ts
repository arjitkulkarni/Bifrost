import ts from 'typescript6';
import type { SourceLocation } from '@bifrost/shared';
import type { FunctionNode } from '../core/ast';

/** What is known about a response while it travels through the program, and how syntax uses it. */

/** A function call the value is currently inside, so that a return goes back to that call only. */
export interface CallFrame {
  fn: FunctionNode;
  site: ts.Expression;
  /** Properties the result is wrapped in at the site, e.g. `data` for `useSWR(url, fetcher)`. */
  wrap: readonly string[];
  up?: CallFrame;
}

export interface FlowState {
  /** `response`: a fetch Response. `text`: its text. `value`: JSON. `unknown`: an unseen client's result. */
  kind: 'response' | 'text' | 'value' | 'unknown';
  /** Properties to go through before the body is reached. `#0` is a tuple position, `()` a call. */
  wrap: readonly string[];
  /** Position inside the body; arrays are transparent. */
  path: readonly string[];
  /** Array levels entered since the last path segment. */
  arrays: number;
  /** Names overwritten by `{ ...user, name: 'x' }`. */
  omit?: ReadonlySet<string>;
  frame?: CallFrame;
  /** The HTTP status said that the request failed, so this is an error body. */
  isError?: boolean;
}

/** A read with the name node it was found at. */
export interface TracedRead {
  path: readonly string[];
  location: SourceLocation;
  at: ts.Node;
  /** Read from the body of a failed request only. */
  isError?: boolean;
}

/** A declared type seen for (a part of) the body. */
export interface TypeRoot {
  type: ts.Type;
  path: readonly string[];
  arrays: number;
}

export const isSamePath = (a: readonly string[], b: readonly string[]): boolean =>
  a.length === b.length && a.every((part, i) => part === b[i]);

export const isTransparent = (node: ts.Node): node is ts.Expression =>
  ts.isParenthesizedExpression(node) ||
  ts.isAwaitExpression(node) ||
  ts.isAsExpression(node) ||
  ts.isTypeAssertionExpression(node) ||
  ts.isNonNullExpression(node) ||
  ts.isSatisfiesExpression(node);

/**
 * Does this syntax use a value without handing its fields on? Testing, printing or discarding a
 * value needs no particular field. Everything not listed may read fields that nobody sees, so the
 * caller has to note the gap instead of concluding that nothing is read.
 */
export function isUsedAsWhole(parent: ts.Node, node: ts.Node): boolean {
  if (ts.isTemplateSpan(parent)) return !ts.isTaggedTemplateExpression(parent.parent.parent);
  if (ts.isElementAccessExpression(parent)) return parent.argumentExpression === node;
  return (
    ts.isExpressionStatement(parent) ||
    ts.isVoidExpression(parent) ||
    ts.isTypeOfExpression(parent) ||
    ts.isDeleteExpression(parent) ||
    ts.isPrefixUnaryExpression(parent) ||
    ts.isPostfixUnaryExpression(parent) ||
    ts.isConditionalExpression(parent) ||
    ts.isIfStatement(parent) ||
    ts.isWhileStatement(parent) ||
    ts.isDoStatement(parent) ||
    ts.isForStatement(parent) ||
    ts.isSwitchStatement(parent) ||
    ts.isCaseClause(parent) ||
    ts.isThrowStatement(parent) ||
    ts.isComputedPropertyName(parent) ||
    ts.isTypeQueryNode(parent)
  );
}

/** `const { password, ...rest } = user`: the name is only there to leave the field out. */
export const isLeftOut = (element: ts.BindingElement, uses: number): boolean =>
  uses === 0 &&
  ts.isObjectBindingPattern(element.parent) &&
  element.parent.elements.some((e) => e.dotDotDotToken !== undefined && e !== element);
