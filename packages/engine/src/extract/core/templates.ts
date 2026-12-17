import ts from 'typescript6';
import { lastName, memberAccess, returnedExpressions, unwrap, unwrapAwait } from './ast';
import type { ExtractContext } from './context';
import type { Env } from './values';

/**
 * Evaluates string-building expressions symbolically: literals, template strings, concatenation,
 * constants from other files, small URL helpers. The result lists alternatives, each a sequence of
 * known text and named gaps, so `${API_URL}/users/${id}` keeps its structure without running code.
 */

export type Part =
  /** `names` are the constants the text was read from, e.g. ["API_URL"]. */
  | { kind: 'text'; text: string; names?: readonly string[] }
  | { kind: 'env'; name: string }
  | { kind: 'param'; param: ts.ParameterDeclaration; name: string }
  | { kind: 'dynamic'; name?: string; isCall?: boolean };

export type Template = readonly Part[];

const MAX_ALTERNATIVES = 32;
const MAX_DEPTH = 20;
/** String methods that at most trim or change case; the structure of the URL survives. */
const COSMETIC = new Set([
  'toString',
  'trim',
  'trimStart',
  'trimEnd',
  'replace',
  'replaceAll',
  'toLowerCase',
  'valueOf',
]);
const ENCODERS = new Set(['encodeURIComponent', 'encodeURI', 'String']);

/** `process.env.X`, `process.env['X']` or `import.meta.env.X`. */
export function envMember(
  node: ts.Node,
): { key: string; kind: 'process.env' | 'import.meta.env'; nameNode: ts.Node } | undefined {
  const access = memberAccess(node);
  const kind = access && envObject(access.target);
  return kind ? { key: access.name, kind, nameNode: access.nameNode } : undefined;
}

/** The environment object itself: `process.env` or `import.meta.env`. */
export function envObject(expr: ts.Expression): 'process.env' | 'import.meta.env' | undefined {
  const access = memberAccess(unwrap(expr));
  if (access?.name !== 'env') return undefined;
  const target = unwrap(access.target);
  if (ts.isMetaProperty(target)) return 'import.meta.env';
  const isProcess =
    (ts.isIdentifier(target) && target.text === 'process') ||
    (memberAccess(target)?.name === 'process' &&
      lastName(memberAccess(target)!.target) === 'globalThis');
  return isProcess ? 'process.env' : undefined;
}

export class TemplateEvaluator {
  private steps = 0;

  constructor(private readonly ctx: ExtractContext) {}

  evaluate(expr: ts.Expression, env?: Env): Template[] {
    this.steps = 0;
    return this.alternatives(expr, env, 0);
  }

  /** Every constant string an expression can be, or undefined when some part is not constant. */
  constants(expr: ts.Expression, env?: Env): string[] | undefined {
    const out = new Set<string>();
    for (const template of this.evaluate(expr, env)) {
      if (!template.every((p) => p.kind === 'text')) return undefined;
      out.add(template.map((p) => p.text).join(''));
    }
    return out.size > 0 ? [...out] : undefined;
  }

  private alternatives(expr: ts.Expression, env: Env | undefined, depth: number): Template[] {
    const node = unwrapAwait(expr);
    const gap: Template[] = [
      [{ kind: 'dynamic', ...(lastName(node) ? { name: lastName(node)! } : {}) }],
    ];
    if (depth > MAX_DEPTH || ++this.steps > 600) return gap;
    const next = (e: ts.Expression, scope = env) => this.alternatives(e, scope, depth + 1);

    if (ts.isStringLiteralLike(node) || ts.isNumericLiteral(node))
      return [[{ kind: 'text', text: node.text }]];
    if (ts.isTemplateExpression(node)) {
      let out: Template[] = [[{ kind: 'text', text: node.head.text }]];
      for (const span of node.templateSpans) {
        out = product(out, next(span.expression));
        out = product(out, [[{ kind: 'text', text: span.literal.text }]]);
      }
      return out;
    }
    if (ts.isConditionalExpression(node))
      return limit([...next(node.whenTrue), ...next(node.whenFalse)]);
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind;
      if (op === ts.SyntaxKind.PlusToken) return product(next(node.left), next(node.right));
      if (op === ts.SyntaxKind.QuestionQuestionToken || op === ts.SyntaxKind.BarBarToken) {
        return preferConfigured([...next(node.left), ...next(node.right)]);
      }
      return gap;
    }
    const variable = envMember(node);
    if (variable) return [[{ kind: 'env', name: variable.key }]];
    if (ts.isCallExpression(node)) return this.call(node, env, depth, gap);
    if (ts.isNewExpression(node)) return this.construct(node, env, depth, gap);
    if (ts.isIdentifier(node) || memberAccess(node)) return this.reference(node, env, depth, gap);
    if (ts.isElementAccessExpression(node)) return this.entries(node.expression, env, depth) ?? gap;
    return gap;
  }

  /** `PATHS[kind]` with `const PATHS = { users: '/api/users', … }`: any of them. */
  private entries(
    table: ts.Expression,
    env: Env | undefined,
    depth: number,
  ): Template[] | undefined {
    const out: Template[] = [];
    for (const { node, env: scope } of this.ctx.values.resolve(table, env)) {
      if (!ts.isObjectLiteralExpression(node)) return undefined;
      for (const property of node.properties) {
        if (!ts.isPropertyAssignment(property)) return undefined;
        out.push(...this.alternatives(property.initializer, scope, depth + 1));
      }
    }
    return out.length > 0 ? limit(out) : undefined;
  }

  private reference(
    node: ts.Expression,
    env: Env | undefined,
    depth: number,
    gap: Template[],
  ): Template[] {
    const access = memberAccess(node);
    // `new URL(path, base).href` is still that URL.
    if (
      access &&
      ['href', 'pathname'].includes(access.name) &&
      ts.isNewExpression(unwrap(access.target))
    ) {
      return this.alternatives(access.target, env, depth + 1);
    }
    const name = lastName(node) ?? '';
    const variable = ts.isIdentifier(node) ? this.variable(node) : undefined;
    if (variable?.initializer && !ts.isBindingElement(variable.name)) {
      const start = this.alternatives(variable.initializer, env, depth + 1);
      return limit(this.reassigned(variable, start, env, depth)).map((t) => rename(t, name));
    }
    const out: Template[] = [];
    for (const value of this.ctx.values.resolve(node, env)) {
      if (value.absent) out.push([]);
      else if (value.external) return gap;
      else if (ts.isParameter(value.node)) out.push([{ kind: 'param', param: value.node, name }]);
      else if (value.node === node || !ts.isExpression(value.node)) out.push(...gap);
      else
        out.push(
          ...this.alternatives(value.node, value.env, depth + 1).map((t) => rename(t, name)),
        );
    }
    if (out.every((t) => t[0]?.kind === 'dynamic')) {
      const parameter = this.rootParameter(node);
      if (parameter && env?.lookup(parameter) === undefined)
        return [[{ kind: 'param', param: parameter, name }]];
      const type = this.ctx.checker.getTypeAtLocation(node);
      if (type.isStringLiteral()) return [[{ kind: 'text', text: type.value, names: [name] }]];
    }
    return out.length > 0 ? preferConfigured(limit(out)) : gap;
  }

  /** The variable declaration behind an identifier, following imports. */
  private variable(node: ts.Identifier): ts.VariableDeclaration | undefined {
    let symbol = this.ctx.references.valueSymbol(node);
    if (symbol && symbol.flags & ts.SymbolFlags.Alias)
      symbol = this.ctx.checker.getAliasedSymbol(symbol);
    const declaration = symbol?.valueDeclaration;
    return declaration && ts.isVariableDeclaration(declaration) && ts.isIdentifier(declaration.name)
      ? declaration
      : undefined;
  }

  /**
   * `let url = '/users'; if (q) url += '?q=' + q;` keeps its path. Any other later write could
   * change the path, so the variable then counts as its known values plus the new ones.
   */
  private reassigned(
    variable: ts.VariableDeclaration,
    start: Template[],
    env: Env | undefined,
    depth: number,
  ): Template[] {
    if (ts.getCombinedNodeFlags(variable) & ts.NodeFlags.Const) return start;
    const symbol = this.ctx.checker.getSymbolAtLocation(variable.name);
    if (!symbol) return start;
    let out = start;
    for (const id of this.ctx.references.ofSymbol(symbol, (variable.name as ts.Identifier).text)) {
      const parent = id.parent;
      if (!ts.isBinaryExpression(parent) || parent.left !== id) continue;
      const added = this.alternatives(parent.right, env, depth + 1);
      if (parent.operatorToken.kind === ts.SyntaxKind.EqualsToken) out = [...out, ...added];
      else if (parent.operatorToken.kind === ts.SyntaxKind.PlusEqualsToken) {
        const isQuery = added.every((t) => t[0]?.kind === 'text' && /^[?&#]/.test(t[0].text));
        if (!isQuery) out = product(out, added);
      }
    }
    return out;
  }

  /** The parameter that `path`, `options.path` or a destructured `{ path }` is taken from. */
  private rootParameter(node: ts.Expression): ts.ParameterDeclaration | undefined {
    let base = node;
    for (let access = memberAccess(base); access; access = memberAccess(base))
      base = unwrap(access.target);
    if (!ts.isIdentifier(base)) return undefined;
    let declaration: ts.Node | undefined = this.ctx.references.valueSymbol(base)?.valueDeclaration;
    while (declaration && ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
    return declaration && ts.isParameter(declaration) ? declaration : undefined;
  }

  private call(
    node: ts.CallExpression,
    env: Env | undefined,
    depth: number,
    gap: Template[],
  ): Template[] {
    const callee = unwrap(node.expression);
    const first = node.arguments[0];
    const next = (e: ts.Expression) => this.alternatives(e, env, depth + 1);
    if (ts.isIdentifier(callee) && ENCODERS.has(callee.text) && first) {
      // An encoded or stringified parameter fills one segment; it is never a whole path.
      return next(first).map((t) =>
        t.every((p) => p.kind === 'text') ? t : [{ kind: 'dynamic' } as Part],
      );
    }
    const access = memberAccess(callee);
    if (access && COSMETIC.has(access.name)) return next(access.target);
    if (access?.name === 'concat')
      return node.arguments.reduce((out, a) => product(out, next(a)), next(access.target));
    if (access?.name === 'join') {
      const list = unwrap(access.target);
      const separator = first ? this.constants(first, env)?.[0] : ',';
      if (ts.isArrayLiteralExpression(list) && separator !== undefined) {
        return list.elements.reduce<Template[]>(
          (out, e, i) =>
            product(i === 0 ? out : product(out, [[{ kind: 'text', text: separator }]]), next(e)),
          [[]],
        );
      }
    }
    const out: Template[] = [];
    for (const { fn, env: closure } of this.ctx.values.functionsOf(callee, env)) {
      const inner = this.ctx.values.bind(fn, node.arguments, env, closure);
      for (const returned of returnedExpressions(fn))
        out.push(...this.alternatives(returned, inner, depth + 1));
    }
    const name = access?.name ?? (ts.isIdentifier(callee) ? callee.text : undefined);
    return out.length > 0
      ? limit(out)
      : gap.map(() => [{ kind: 'dynamic', isCall: true, ...(name ? { name } : {}) }]);
  }

  /** `new URL('/users', base)` and `new Request(url, init)` */
  private construct(
    node: ts.NewExpression,
    env: Env | undefined,
    depth: number,
    gap: Template[],
  ): Template[] {
    const name = lastName(node.expression);
    const [first, second] = node.arguments ?? [];
    if (!first || (name !== 'URL' && name !== 'Request')) return gap;
    const target = this.alternatives(first, env, depth + 1);
    if (name === 'Request' || !second) return target;
    const absolute = target.every(
      (t) => t[0]?.kind === 'text' && /^[a-z][a-z0-9+.-]*:/i.test(t[0].text),
    );
    if (absolute) return target;
    // Only the origin of the base is kept for absolute paths, so its own path is not reliable.
    const base = this.alternatives(second, env, depth + 1);
    return product(base, product([[{ kind: 'text', text: '/' }]], target));
  }
}

/** What is left out stays visible as a text that is not known. */
const limit = (templates: Template[]): Template[] =>
  templates.length > MAX_ALTERNATIVES
    ? [...templates.slice(0, MAX_ALTERNATIVES - 1), [{ kind: 'dynamic' }]]
    : templates;

function product(left: readonly Template[], right: readonly Template[]): Template[] {
  const out: Template[] = [];
  for (const a of left) {
    for (const b of right) {
      if (out.length > MAX_ALTERNATIVES) return limit(out);
      out.push([...a, ...b]);
    }
  }
  return limit(out);
}

/** Only a completely constant text is "the value of" a name; `url = \`/users/${id}\`` is not. */
const rename = (template: Template, name: string): Template =>
  template.every((p) => p.kind === 'text')
    ? template.map((p) => ({ ...p, names: [...(p.names ?? []), name] }))
    : template;

/**
 * `import.meta.env.VITE_API_URL ?? 'http://localhost:3000'`: the environment decides in every
 * deployment; the literal is a development default and must not be mistaken for the real address.
 */
function preferConfigured(templates: Template[]): Template[] {
  const configured = templates.filter((t) => t[0]?.kind === 'env');
  if (configured.length > 0) return configured;
  const filled = templates.filter((t) => t.length > 0);
  return filled.length > 0 ? filled : templates;
}
