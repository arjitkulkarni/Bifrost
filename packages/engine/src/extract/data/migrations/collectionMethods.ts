import ts from 'typescript6';
import { isFunctionNode, memberAccess, returnedExpressions, unwrap, walk } from '../../core/ast';
import type { ExtractContext } from '../../core/context';
import type { TemplateEvaluator } from '../../core/templates';
import type { Env } from '../../core/values';
import { pipelineUse } from '../queryFields';
import type { OperationRecorder } from './recorder';
import { UpdateReader } from './updates';

/** What a method call on a MongoDB collection does to stored data. */

/** Methods that read, or only change how the driver behaves. */
const HARMLESS = new Set([
  ...[
    'find',
    'findOne',
    'findById',
    'distinct',
    'count',
    'countDocuments',
    'estimatedDocumentCount',
    'watch',
  ],
  ...[
    'indexes',
    'listIndexes',
    'indexExists',
    'indexInformation',
    'isCapped',
    'options',
    'stats',
    'exists',
  ],
  ...['listSearchIndexes', 'collection', 'init', 'ensureIndexes', 'withReadPreference', 'where'],
]);
const UPDATES = new Set([
  'update',
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'findByIdAndUpdate',
]);
const INSERTS = new Set(['insert', 'insertOne', 'insertMany', 'create']);
const REMOVALS = new Set([
  ...[
    'deleteOne',
    'deleteMany',
    'remove',
    'findOneAndDelete',
    'findByIdAndDelete',
    'findOneAndRemove',
  ],
  ...['replaceOne', 'findOneAndReplace'],
]);
const CREATES_INDEX = new Set([
  'createIndex',
  'createIndexes',
  'ensureIndex',
  'syncIndexes',
  'createSearchIndex',
]);
const DROPS_INDEX = new Set(['dropIndex', 'dropIndexes', 'dropAllIndexes', 'dropSearchIndex']);

interface Element {
  expr: ts.Expression;
  env?: Env;
}

export class CollectionMethods {
  private readonly updates: UpdateReader;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
    private readonly recorder: OperationRecorder,
  ) {
    this.updates = new UpdateReader(ctx, templates, recorder);
  }

  /** `site` is the node whose line is reported: the method name of a possibly multi-line chain. */
  read(
    method: string,
    call: ts.CallExpression,
    site: ts.Node,
    collection: string | undefined,
    env?: Env,
  ): void {
    const { recorder } = this;
    const [first, second] = call.arguments;
    if (HARMLESS.has(method)) return;
    if (method === 'aggregate') {
      for (const other of first ? pipelineUse(this.ctx, first).collections : []) {
        if (other.mode === 'write')
          recorder.add('updateData', other.node, { collection: other.name, destructive: true });
      }
      return;
    }
    if (collection === undefined) {
      recorder.add('unknown', site);
    } else if (UPDATES.has(method)) {
      this.updates.read(
        collection,
        site,
        method === 'findByIdAndUpdate' ? undefined : first,
        second,
        env,
      );
    } else if (INSERTS.has(method)) recorder.add('updateData', site, { collection });
    else if (REMOVALS.has(method))
      recorder.add('updateData', site, { collection, destructive: true });
    else if (CREATES_INDEX.has(method)) recorder.add('createIndex', site, { collection });
    else if (DROPS_INDEX.has(method)) recorder.add('dropIndex', site, { collection });
    else if (method === 'drop') recorder.add('dropCollection', site, { collection });
    else if (method === 'rename') this.rename(collection, first, site, env);
    else if (method === 'bulkWrite') this.bulk(collection, first, site, env);
    else recorder.add('unknown', site, { collection });
  }

  rename(
    collection: string | undefined,
    name: ts.Expression | undefined,
    site: ts.Node,
    env?: Env,
  ): void {
    const to = name && this.templates.constants(name, env)?.[0];
    if (collection === undefined || to === undefined)
      this.recorder.add('unknown', site, { collection });
    else this.recorder.add('renameCollection', site, { collection, to });
  }

  /** `[{ updateMany: { filter, update } }, { deleteOne: { filter } }]` */
  private bulk(
    collection: string,
    list: ts.Expression | undefined,
    site: ts.Node,
    env?: Env,
  ): void {
    const elements = list && this.elementsOf(list, env);
    if (!elements || elements.length === 0) {
      this.recorder.add('unknown', site, { collection });
      return;
    }
    for (const element of elements) {
      const [entry] = this.updates.entriesOf(element.expr, element.env) ?? [];
      const body = entry?.value && this.updates.entriesOf(entry.value, entry.env);
      const method = entry?.key;
      if (!entry || !body || method === undefined)
        this.recorder.add('unknown', element.expr, { collection });
      else if (UPDATES.has(method)) {
        const part = (name: string) => body.find((b) => b.key === name);
        this.updates.read(
          collection,
          entry.node,
          part('filter')?.value,
          part('update')?.value,
          part('update')?.env,
        );
      } else if (INSERTS.has(method)) this.recorder.add('updateData', entry.node, { collection });
      else if (REMOVALS.has(method))
        this.recorder.add('updateData', entry.node, { collection, destructive: true });
      else this.recorder.add('unknown', entry.node, { collection });
    }
  }

  /** Elements of a literal list, of `docs.map((d) => ({ … }))`, or pushed to a local array. */
  private elementsOf(list: ts.Expression, env?: Env): Element[] | undefined {
    const out: Element[] = [];
    for (const { node, env: scope } of this.ctx.values.resolve(list, env)) {
      const inScope = (expr: ts.Expression): Element => ({
        expr,
        ...(scope ? { env: scope } : {}),
      });
      if (ts.isArrayLiteralExpression(node)) {
        if (node.elements.some((e) => ts.isSpreadElement(e))) return undefined;
        out.push(...node.elements.map(inScope), ...this.pushedTo(list).map(inScope));
        continue;
      }
      const access = ts.isCallExpression(node) ? memberAccess(unwrap(node.expression)) : undefined;
      const callback =
        access?.name === 'map' && ts.isCallExpression(node) ? node.arguments[0] : undefined;
      const inner = callback && unwrap(callback);
      if (!inner || !isFunctionNode(inner)) return undefined;
      out.push(...returnedExpressions(inner).map(inScope));
    }
    return out;
  }

  /** `const ops = []; … ops.push({ updateOne: … }); … bulkWrite(ops)` */
  private pushedTo(list: ts.Expression): ts.Expression[] {
    const variable = unwrap(list);
    if (!ts.isIdentifier(variable)) return [];
    const symbol = this.ctx.checker.getSymbolAtLocation(variable);
    const scope = symbol?.valueDeclaration;
    if (!scope) return [];
    const out: ts.Expression[] = [];
    // Migrations are not part of the product code index, so their one file is searched directly.
    walk(scope.getSourceFile(), (node) => {
      if (!ts.isCallExpression(node)) return;
      const access = memberAccess(unwrap(node.expression));
      if (access?.name !== 'push' || !ts.isIdentifier(access.target)) return;
      if (access.target.text !== variable.text) return;
      if (this.ctx.checker.getSymbolAtLocation(access.target) === symbol)
        out.push(...node.arguments);
    });
    return out;
  }
}
