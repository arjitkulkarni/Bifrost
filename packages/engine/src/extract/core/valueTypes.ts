import ts from 'typescript6';
import { isFunctionNode } from './ast';

/**
 * The vocabulary of value resolution: where a value comes from (`Value`), and which arguments were
 * passed on the way there (`Env`). Kept apart from the resolver so both halves of it can share it.
 */

/** Something imported from outside the snapshot, e.g. { module: "express", path: ["Router"] }. */
export interface External {
  module: string;
  path: readonly string[];
}

export interface Value {
  node: ts.Node;
  env?: Env;
  external?: External;
  /** The value is known to be undefined: an omitted argument or a key the object does not have. */
  absent?: true;
}

export interface Binding {
  expr: ts.Expression;
  env?: Env;
}

/** A parameter, or the variable of a `for…of` loop, whose value depends on how we got here. */
export type Bindable = ts.ParameterDeclaration | ts.VariableDeclaration;

/** Parameter bindings of the calls that led here. `null` means the argument was omitted. */
export class Env {
  constructor(
    private readonly params: ReadonlyMap<Bindable, Binding | null>,
    private readonly outer?: Env,
    private readonly self?: Value,
  ) {}

  lookup(param: Bindable): Binding | null | undefined {
    const own = this.params.get(param);
    return own !== undefined ? own : this.outer?.lookup(param);
  }

  get thisValue(): Value | undefined {
    return this.self ?? this.outer?.thisValue;
  }
}

/** Package entry points add nothing to identity: `express.default.Router` is `express.Router`. */
export const externalMember = (external: External): string =>
  external.path.filter((p) => p !== 'default' && p !== '*').join('.');

export const isNothing = (value: Value): boolean =>
  value.absent === true ||
  value.node.kind === ts.SyntaxKind.NullKeyword ||
  (ts.isStringLiteralLike(value.node) && value.node.text === '') ||
  (ts.isIdentifier(value.node) && value.node.text === 'undefined');

/** Certainly not null or undefined, so the right side of `??` cannot be reached. */
export const isDefinite = (value: Value): boolean =>
  ts.isStringLiteralLike(value.node) ||
  ts.isNumericLiteral(value.node) ||
  ts.isObjectLiteralExpression(value.node) ||
  ts.isArrayLiteralExpression(value.node) ||
  ts.isNewExpression(value.node) ||
  ts.isClassLike(value.node) ||
  isFunctionNode(value.node);
