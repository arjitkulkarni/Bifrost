import ts from 'typescript6';
import { isFunctionNode, memberAccess, propertyNameText, unwrap } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { calleeNames, QUERY_OPTIONS } from './callNames';

/**
 * Finds the functions in the options of a query hook, `{ onSuccess: (user) => … }`, also when a
 * hook of the repository passes them on for its callers: `useMutation({ mutationFn, ...options })`.
 */

/** An option as written, `setUser` in `{ onSuccess: setUser }`, or a method. */
export type OptionValue = ts.Expression | ts.MethodDeclaration;

export interface Options {
  objects: Array<ts.ObjectLiteralExpression | ts.JsxAttributes>;
  /** Other code that is not visible may add options. */
  isOpen: boolean;
}

const MAX_DEPTH = 6;

export class OptionReader {
  /** What is being looked up, so that a function that passes its options to itself ends. */
  private readonly active = new Set<ts.Node>();

  constructor(private readonly ctx: ExtractContext) {}

  read(expressions: readonly ts.Expression[]): Options {
    const out: Options = { objects: [], isOpen: false };
    const seen = new Set<ts.Node>();
    for (const expr of expressions) this.collect(expr, out, seen, 0);
    return out;
  }

  /** Values of one option; nothing when nobody sets it. */
  valuesOf(options: Options, name: string): OptionValue[] {
    return options.objects.flatMap((object) => valueIn(object, name));
  }

  /**
   * What callers pass where a function hands one of its parameters on: `options`, `onSaved` from
   * `{ onSaved }`, `options?.onSuccess`. Undefined when `expr` is not (a part of) a parameter, or
   * when the callers are not known.
   */
  passedFor(expr: ts.Expression): OptionValue[] | undefined {
    const node = unwrap(expr);
    if (this.active.has(node)) return [];
    this.active.add(node);
    try {
      return this.lookUp(node);
    } finally {
      this.active.delete(node);
    }
  }

  private lookUp(node: ts.Expression): OptionValue[] | undefined {
    const access = memberAccess(node);
    if (access) return this.pick(this.passedFor(access.target), access.name);
    if (!ts.isIdentifier(node)) return undefined;
    const declaration = this.ctx.references.valueSymbol(node)?.valueDeclaration;
    if (!declaration) return undefined;
    if (ts.isParameter(declaration)) return this.argumentsFor(declaration);
    if (!ts.isBindingElement(declaration) || !ts.isObjectBindingPattern(declaration.parent))
      return undefined;
    const param = declaration.parent.parent;
    if (!ts.isParameter(param)) return undefined;
    const given = this.argumentsFor(param);
    // `{ id, ...options }`: a superset, which has the same functions.
    if (!given || declaration.dotDotDotToken) return given;
    const name = propertyNameText(declaration.propertyName ?? declaration.name);
    return name === undefined ? undefined : this.pick(given, name);
  }

  private pick(objects: OptionValue[] | undefined, name: string): OptionValue[] | undefined {
    if (!objects) return undefined;
    const options = this.read(
      objects.filter((o): o is ts.Expression => !ts.isMethodDeclaration(o)),
    );
    const values = this.valuesOf(options, name);
    return values.length === 0 && options.isOpen ? undefined : values;
  }

  private argumentsFor(param: ts.ParameterDeclaration): OptionValue[] | undefined {
    const fn = param.parent;
    if (!isFunctionNode(fn) || param.dotDotDotToken) return undefined;
    const position = fn.parameters.indexOf(param);
    const out: OptionValue[] = [];
    let callers = 0;
    for (const reference of this.ctx.references.ofFunction(fn)) {
      const { parent } = reference;
      if (ts.isCallExpression(parent) && parent.expression === reference) {
        callers++;
        const argument = parent.arguments[position];
        if (argument) out.push(argument);
      } else if (ts.isJsxSelfClosingElement(parent) || ts.isJsxOpeningElement(parent)) {
        callers++;
        // The attributes of `<Form onSaved={…} />` are the object that the component receives.
        out.push(parent.attributes as unknown as ts.Expression);
      }
    }
    return callers > 0 ? out : undefined;
  }

  private collect(expr: ts.Expression, out: Options, seen: Set<ts.Node>, depth: number): void {
    const node = unwrap(expr);
    if (seen.has(node)) return;
    seen.add(node);
    if (depth > MAX_DEPTH) {
      out.isOpen = true;
      return;
    }
    const next = (e: ts.Expression | undefined) => e && this.collect(e, out, seen, depth + 1);
    if (ts.isObjectLiteralExpression(node) || ts.isJsxAttributes(node)) {
      out.objects.push(node);
      for (const property of node.properties)
        if (ts.isSpreadAssignment(property) || ts.isJsxSpreadAttribute(property))
          next(property.expression);
      return;
    }
    if (ts.isConditionalExpression(node)) {
      next(node.whenTrue);
      next(node.whenFalse);
      return;
    }
    if (ts.isBinaryExpression(node)) return void next(node.right);
    if (ts.isCallExpression(node) && QUERY_OPTIONS.test(calleeNames(node).name))
      return void next(node.arguments[0]);
    const given = this.passedFor(node);
    if (given) {
      for (const value of given) if (!ts.isMethodDeclaration(value)) next(value);
      return;
    }
    const values = this.ctx.values.resolve(node);
    for (const value of values) {
      if (value.node !== node && ts.isExpression(value.node)) next(value.node);
      else if (!value.absent && this.mayHaveOptions(node)) out.isOpen = true;
    }
  }

  private mayHaveOptions(node: ts.Expression): boolean {
    const type = this.ctx.checker.getTypeAtLocation(node);
    if (type.flags & ts.TypeFlags.Any) return true;
    const present = this.ctx.checker.getNonNullableType(type);
    return ['select', 'onSuccess', 'onSettled'].some((name) => present.getProperty(name));
  }
}

function valueIn(
  object: ts.ObjectLiteralExpression | ts.JsxAttributes,
  name: string,
): OptionValue[] {
  for (const property of object.properties) {
    if (ts.isSpreadAssignment(property) || ts.isJsxSpreadAttribute(property)) continue;
    if (ts.isJsxAttribute(property)) {
      const value = property.initializer;
      if (property.name.getText() !== name || !value || !ts.isJsxExpression(value)) continue;
      return value.expression ? [value.expression] : [];
    }
    if (propertyNameText(property.name) !== name) continue;
    if (ts.isMethodDeclaration(property)) return [property];
    if (ts.isPropertyAssignment(property)) return [property.initializer];
    if (ts.isShorthandPropertyAssignment(property)) return [property.name];
  }
  return [];
}
