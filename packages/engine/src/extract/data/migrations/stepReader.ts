import ts from 'typescript6';
import {
  isFunctionNode,
  memberAccess,
  unwrap,
  unwrapAwait,
  type FunctionNode,
} from '../../core/ast';
import type { ExtractContext } from '../../core/context';
import type { TemplateEvaluator } from '../../core/templates';
import { Env, type Value } from '../../core/values';
import type { CollectionFinder } from '../accesses';
import { CollectionMethods } from './collectionMethods';
import type { OperationRecorder } from './recorder';
import { readSql } from './sqlStatements';

/**
 * Reads the `up` function of a JavaScript migration. Helpers are followed, loops over literal
 * lists are unrolled, and SQL strings are parsed. Whenever the database handle reaches code whose
 * effect is not known, an `unknown` operation records that.
 */

/** Members that still give access to the database, as opposed to documents read from it. */
const HANDLE_MEMBERS = new Set([
  ...[
    'collection',
    'db',
    'connection',
    'schema',
    'context',
    'client',
    'admin',
    'session',
    'startSession',
  ],
  ...['default', 'withSchema', 'manager', 'queryRunner'],
]);
/** Calls on a handle that do not change stored data. */
const HARMLESS = new Set([
  ...[
    'startSession',
    'withSession',
    'withTransaction',
    'startTransaction',
    'commitTransaction',
    'endSession',
  ],
  ...[
    'abortTransaction',
    'inTransaction',
    'transaction',
    'listCollections',
    'collections',
    'stats',
    'ping',
    'log',
  ],
  ...[
    'connect',
    'close',
    'disconnect',
    'on',
    'once',
    'off',
    'asPromise',
    'then',
    'catch',
    'finally',
  ],
]);
/** Methods on the database itself; the names are distinctive enough to accept any receiver. */
const DATABASE_METHODS = new Set([
  'createCollection',
  'dropCollection',
  'renameCollection',
  'dropDatabase',
]);
const SQL_METHODS = new Set([
  ...[
    'query',
    'raw',
    'execute',
    'exec',
    'run',
    'runSql',
    'sql',
    'none',
    'any',
    'unsafe',
    '$executeRawUnsafe',
  ],
]);
/** Continuation callbacks some tools pass to `up(db, next)`. */
const CALLBACK_NAME = /^(?:next|done|cb|callback)$/;
const MAX_DEPTH = 12;
const MAX_VISITS = 60_000;
const MAX_LOOP_ENTRIES = 200;

export class StepReader {
  private readonly methods: CollectionMethods;
  private readonly stack = new Set<FunctionNode>();
  private readonly visited = new Set<FunctionNode>();
  private visits = 0;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
    private readonly collections: CollectionFinder,
    private readonly recorder: OperationRecorder,
    /** The exported step functions; their parameters are the database handles. */
    private readonly steps: ReadonlySet<FunctionNode>,
  ) {
    this.methods = new CollectionMethods(ctx, templates, recorder);
  }

  read(step: FunctionNode, env?: Env): void {
    this.enter(step, env);
  }

  private enter(fn: FunctionNode, env: Env | undefined): void {
    if (!fn.body || this.stack.has(fn) || this.stack.size >= MAX_DEPTH) return;
    this.stack.add(fn);
    this.visited.add(fn);
    const helpers: FunctionNode[] = [];
    this.visit(fn.body, env, helpers);
    // Named inner functions are read where they are called, with their arguments. One that is
    // never called by name may still run, for example through an object.
    for (const helper of helpers) if (!this.visited.has(helper)) this.enter(helper, env);
    this.stack.delete(fn);
  }

  private visit(node: ts.Node, env: Env | undefined, helpers: FunctionNode[]): void {
    if (++this.visits > MAX_VISITS) {
      if (this.visits === MAX_VISITS + 1) this.recorder.add('unknown', node);
      return;
    }
    if (isFunctionNode(node) && isNamed(node)) {
      helpers.push(node);
      return;
    }
    if (ts.isForOfStatement(node) && ts.isVariableDeclarationList(node.initializer)) {
      this.visit(node.expression, env, helpers);
      const variable = node.initializer.declarations[0];
      const entries = variable ? this.entriesOf(node.expression, env) : [];
      for (const e of entries) {
        this.visit(node.statement, new Env(new Map([[variable!, e]]), env), helpers);
      }
      if (entries.length === 0) this.visit(node.statement, env, helpers);
      return;
    }
    if (ts.isCallExpression(node) && this.unrolledCallback(node, env, helpers)) return;
    if (ts.isCallExpression(node)) this.call(node, env);
    else if (ts.isNewExpression(node) && node.arguments?.some((a) => this.passesHandle(a, env))) {
      this.recorder.add('unknown', node);
    } else if (ts.isTaggedTemplateExpression(node)) this.taggedSql(node, env);
    ts.forEachChild(node, (child) => this.visit(child, env, helpers));
  }

  /** `['users', 'accounts'].forEach((name) => db.collection(name).drop())` */
  private unrolledCallback(
    call: ts.CallExpression,
    env: Env | undefined,
    helpers: FunctionNode[],
  ): boolean {
    const access = memberAccess(unwrap(call.expression));
    const callback = call.arguments[0] && unwrap(call.arguments[0]);
    if (!access || !callback || !isFunctionNode(callback) || !callback.body) return false;
    if (access.name !== 'forEach' && access.name !== 'map') return false;
    const parameter = callback.parameters[0];
    const entries = parameter ? this.entriesOf(access.target, env) : [];
    for (const e of entries)
      this.visit(callback.body, new Env(new Map([[parameter!, e]]), env), helpers);
    return entries.length > 0;
  }

  private entriesOf(
    list: ts.Expression,
    env: Env | undefined,
  ): Array<{ expr: ts.Expression; env?: Env }> {
    return this.ctx.values
      .resolve(list, env)
      .flatMap((v) =>
        ts.isArrayLiteralExpression(v.node)
          ? v.node.elements.map((expr) => ({ expr, ...(v.env ? { env: v.env } : {}) }))
          : [],
      )
      .filter((e) => !ts.isSpreadElement(e.expr))
      .slice(0, MAX_LOOP_ENTRIES);
  }

  private call(node: ts.CallExpression, env: Env | undefined): void {
    const callee = unwrap(node.expression);
    const access = memberAccess(callee);
    if (access) {
      const found = this.collections.lookup(access.target, env);
      for (const collection of found)
        this.methods.read(access.name, node, access.nameNode, collection, env);
      if (found.length > 0) return;
      if (DATABASE_METHODS.has(access.name))
        return this.databaseMethod(access.name, node, access.nameNode, env);
      if (SQL_METHODS.has(access.name) && this.sqlCall(access.target, node, env)) return;
    }
    const functions = this.ctx.values.functionsOf(callee, env);
    for (const { fn, env: closure } of functions) {
      this.recorder.inside(node, () =>
        this.enter(fn, this.ctx.values.bind(fn, node.arguments, env, closure)),
      );
    }
    for (const argument of node.arguments) {
      // `docs.map(migrateOne)`: the helper runs although nothing calls it by name.
      const value = unwrap(argument);
      if (!ts.isIdentifier(value)) continue;
      for (const { fn, env: closure } of this.ctx.values.functionsOf(value, env)) {
        this.recorder.inside(node, () => this.enter(fn, closure));
      }
    }
    if (functions.length > 0) return;
    const isUnreadable = access
      ? !HARMLESS.has(access.name) &&
        !HANDLE_MEMBERS.has(access.name) &&
        this.isHandle(access.target, env)
      : this.isHandle(callee, env);
    const isHarmless = access !== undefined && HARMLESS.has(access.name);
    if (isUnreadable || (!isHarmless && node.arguments.some((a) => this.passesHandle(a, env)))) {
      this.recorder.add('unknown', access ? access.nameNode : node);
    }
  }

  private databaseMethod(
    method: string,
    call: ts.CallExpression,
    site: ts.Node,
    env: Env | undefined,
  ): void {
    const [first, second] = call.arguments;
    const collection = first && this.templates.constants(first, env)?.[0];
    if (method === 'renameCollection') this.methods.rename(collection, second, site, env);
    else if (method === 'dropDatabase' || collection === undefined)
      this.recorder.add('unknown', site);
    else
      this.recorder.add(method === 'dropCollection' ? 'dropCollection' : 'createCollection', site, {
        collection,
      });
  }

  /** `queryRunner.query('ALTER TABLE …')`. Returns false when the argument is not SQL text. */
  private sqlCall(target: ts.Expression, call: ts.CallExpression, env: Env | undefined): boolean {
    const first = call.arguments[0];
    const texts = first && this.templates.constants(first, env);
    if (!first || !texts?.some((t) => /^\s*(?:--|\/\*|[A-Za-z]+\s)/.test(t))) return false;
    if (!texts.every((t) => readSql(t).length > 0) && !this.isHandle(target, env)) return false;
    const line = this.recorder.lineOf(first);
    for (const text of texts) {
      for (const op of readSql(text)) this.recorder.push({ ...op, line: line + op.line - 1 });
    }
    return true;
  }

  /** sql`ALTER TABLE …` */
  private taggedSql(node: ts.TaggedTemplateExpression, env: Env | undefined): void {
    const name = ts.isIdentifier(node.tag) ? node.tag.text : memberAccess(node.tag)?.name;
    if (name !== 'sql' && name !== '$executeRaw' && !this.isHandle(node.tag, env)) return;
    if (!ts.isNoSubstitutionTemplateLiteral(node.template)) {
      this.recorder.add('unknown', node);
      return;
    }
    const line = this.recorder.lineOf(node.template);
    for (const op of readSql(node.template.text))
      this.recorder.push({ ...op, line: line + op.line - 1 });
  }

  private passesHandle(argument: ts.Expression, env: Env | undefined): boolean {
    const value = unwrap(argument);
    if (!ts.isObjectLiteralExpression(value)) return this.isHandle(value, env);
    return value.properties.some((p) => {
      if (ts.isPropertyAssignment(p)) return this.isHandle(p.initializer, env);
      // `{ session }` configures a driver call; it is not a way to change data.
      return (
        ts.isShorthandPropertyAssignment(p) &&
        p.name.text !== 'session' &&
        this.isHandle(p.name, env)
      );
    });
  }

  /** Does this expression give access to the database (and not to a document or a result)? */
  private isHandle(expr: ts.Expression, env: Env | undefined, depth = 0): boolean {
    let node = unwrapAwait(expr);
    while (!ts.isIdentifier(node)) {
      const access = memberAccess(node);
      if (access) {
        if (!HANDLE_MEMBERS.has(access.name)) return false;
        node = unwrapAwait(access.target);
      } else if (ts.isCallExpression(node)) node = unwrapAwait(node.expression);
      else return false;
    }
    if (CALLBACK_NAME.test(node.text) || depth > MAX_DEPTH) return false;
    for (const value of this.ctx.values.resolve(node, env)) {
      if (this.isStepParameter(value)) return true;
      if (
        value.node !== node &&
        !value.external &&
        ts.isExpression(value.node) &&
        !isFunctionNode(value.node)
      ) {
        if (this.isHandle(value.node, value.env, depth + 1)) return true;
      }
    }
    // `up({ context: queryInterface })` takes the handle out of the argument.
    let declaration: ts.Node | undefined =
      this.ctx.checker.getSymbolAtLocation(node)?.valueDeclaration;
    if (!declaration || !ts.isBindingElement(declaration)) return false;
    while (ts.isBindingElement(declaration)) declaration = declaration.parent.parent;
    return this.isStepParameter({ node: declaration });
  }

  private isStepParameter({ node }: Value): boolean {
    return ts.isParameter(node) && this.steps.has(node.parent as FunctionNode);
  }
}

/** Function declarations and `const helper = () => …`, as opposed to inline callbacks. */
const isNamed = (fn: FunctionNode): boolean =>
  ts.isFunctionDeclaration(fn) ||
  (ts.isVariableDeclaration(fn.parent) && fn.parent.initializer === fn);
