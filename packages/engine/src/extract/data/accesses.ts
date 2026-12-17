import ts from 'typescript6';
import type { DbAccess } from '../../types';
import { memberAccess, propertyNameText, unwrap } from '../core/ast';
import { guardedCall, type ExtractContext } from '../core/context';
import { compareLocations, compareText, sortedUnique } from '../core/order';
import type { TemplateEvaluator } from '../core/templates';
import type { Env, Value } from '../core/values';
import type { ModelFinder } from './models';
import { fieldNames, fieldWords, pipelineUse } from './queryFields';

/** Reads and writes of MongoDB collections through Mongoose models or the native driver. */

/** What an argument holds. `-` is something without field names, such as an id. */
type Argument = 'fields' | 'projection' | 'word' | 'pipeline' | 'options' | 'bulk' | '-';

const READS = new Map<string, readonly Argument[]>([
  ['find', ['fields', 'projection']],
  ['findOne', ['fields', 'projection']],
  ['findById', ['-', 'projection']],
  ['exists', ['fields']],
  ['count', ['fields']],
  ['countDocuments', ['fields']],
  ['estimatedDocumentCount', []],
  ['distinct', ['word', 'fields']],
  ['aggregate', ['pipeline']],
  ['watch', ['pipeline']],
]);
const WRITES = new Map<string, readonly Argument[]>([
  ['create', ['fields']],
  ['insert', ['fields']],
  ['insertOne', ['fields']],
  ['insertMany', ['fields']],
  ['update', ['fields', 'fields']],
  ['updateOne', ['fields', 'fields']],
  ['updateMany', ['fields', 'fields']],
  ['replaceOne', ['fields', 'fields']],
  ['findOneAndUpdate', ['fields', 'fields']],
  ['findOneAndReplace', ['fields', 'fields']],
  ['findByIdAndUpdate', ['-', 'fields']],
  ['remove', ['fields']],
  ['deleteOne', ['fields']],
  ['deleteMany', ['fields']],
  ['findOneAndDelete', ['fields']],
  ['findOneAndRemove', ['fields']],
  ['findByIdAndDelete', ['-']],
  ['findByIdAndRemove', ['-']],
  ['bulkWrite', ['bulk']],
]);
/** Query helpers chained after a read that name fields. */
const CHAINED = new Set(['select', 'sort', 'where', 'project', 'populate', 'projection']);

export function extractAccesses(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  finder: CollectionFinder,
): DbAccess[] {
  const out: DbAccess[] = [];
  const add = (
    collection: string,
    mode: DbAccess['mode'],
    node: ts.Node,
    fields: Iterable<string>,
  ): void => {
    const location = ctx.program.locate(node);
    out.push({
      collection,
      repoKey: ctx.repoKey,
      file: location.file,
      location,
      mode,
      fields: sortedUnique(fields),
    });
  };
  const readCall = (call: ts.CallExpression): void => {
    const access = memberAccess(unwrap(call.expression));
    if (!access) return;
    if (access.name === 'save') {
      for (const saved of finder.savedDocuments(access.target))
        add(saved.collection, 'write', call, saved.fields);
      return;
    }
    const args = READS.get(access.name) ?? WRITES.get(access.name);
    const collections = args ? finder.collections(access.target) : [];
    if (!args || collections.length === 0) return;
    const fields = new Set<string>();
    call.arguments.forEach((arg, i) => {
      const role = args[i] ?? 'options';
      // Mongoose takes the projection itself here, the driver an options object around it.
      const isOptions = role === 'options' || (role === 'projection' && isDriverOptions(ctx, arg));
      if (isOptions) optionFields(ctx, arg, fields);
      else if (role === 'fields' || role === 'projection') fieldNames(ctx, arg, undefined, fields);
      if (role === 'fields' || role === 'projection' || role === 'word')
        fieldWords(templates, arg, fields);
      if (role === 'bulk') bulkFields(ctx, arg, fields);
      if (role === 'pipeline') {
        const use = pipelineUse(ctx, arg);
        for (const field of use.fields) fields.add(field);
        for (const other of use.collections) add(other.name, other.mode, other.node, other.fields);
      }
    });
    chainedFields(ctx, templates, call, fields);
    const mode = READS.has(access.name) ? 'read' : 'write';
    for (const collection of collections) add(collection, mode, call, fields);
  };
  for (const call of ctx.index.calls) guardedCall(ctx, call, () => readCall(call));
  return out.sort(
    (a, b) =>
      compareLocations(a.location, b.location) ||
      compareText(a.collection, b.collection) ||
      compareText(a.mode, b.mode),
  );
}

/** Finds the collections behind `User`, `db.collection('users')` or `mongoose.model('User')`. */
export class CollectionFinder {
  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
    private readonly models: ModelFinder,
  ) {}

  collections(expr: ts.Expression, env?: Env): string[] {
    return [...new Set(this.lookup(expr, env).filter((name) => name !== undefined))];
  }

  /** Like `collections`, with `undefined` for a collection whose name is not constant. */
  lookup(expr: ts.Expression, env?: Env): Array<string | undefined> {
    return this.ctx.values.resolve(expr, env).flatMap((value) => {
      const model = this.models.collectionOf(value);
      if (model !== undefined) return [model];
      // `User.collection` is the native collection of a model.
      const access = memberAccess(value.node);
      if (access?.name === 'collection') return this.collections(access.target, value.env);
      if (!ts.isCallExpression(value.node)) return [];
      const [name] = value.node.arguments;
      if (!name || memberAccess(unwrap(value.node.expression))?.name !== 'collection') return [];
      return this.templates.constants(name, value.env) ?? [undefined];
    });
  }

  /** `new User({ … }).save()` and `(await User.findById(id)).save()`. */
  savedDocuments(expr: ts.Expression): Array<{ collection: string; fields: Set<string> }> {
    return this.ctx.values.resolve(expr).flatMap((value) => {
      const fields = new Set<string>();
      const source = this.documentSource(value);
      if (!source) return [];
      if (ts.isNewExpression(value.node) && value.node.arguments?.[0]) {
        fieldNames(this.ctx, value.node.arguments[0], value.env, fields);
      }
      return this.collections(source, value.env).map((collection) => ({ collection, fields }));
    });
  }

  /** The model a document was constructed from or loaded through. */
  private documentSource({ node }: Value): ts.Expression | undefined {
    if (ts.isNewExpression(node)) return node.expression;
    let current: ts.Node = node;
    for (let hop = 0; hop < 10 && ts.isCallExpression(current); hop++) {
      const access = memberAccess(unwrap(current.expression));
      if (!access) return undefined;
      if (READS.has(access.name) || WRITES.has(access.name)) return access.target;
      current = unwrap(access.target);
    }
    return undefined;
  }
}

/** `.select('name email').sort({ createdAt: -1 })` after the query. */
function chainedFields(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  start: ts.CallExpression,
  out: Set<string>,
): void {
  let node: ts.Node = start;
  for (let hop = 0; hop < 20; hop++) {
    const access = memberAccess(node.parent);
    const call = node.parent.parent as ts.Node | undefined;
    if (
      access?.target !== node ||
      !call ||
      !ts.isCallExpression(call) ||
      call.expression !== node.parent
    )
      return;
    const first = call.arguments[0];
    if (first && CHAINED.has(access.name)) {
      fieldNames(ctx, first, undefined, out);
      fieldWords(templates, first, out);
    }
    node = call;
  }
}

const DRIVER_OPTIONS =
  /^(?:projection|sort|limit|skip|session|hint|batchSize|maxTimeMS|readPreference|collation)$/;

const isDriverOptions = (ctx: ExtractContext, expr: ts.Expression): boolean =>
  ctx.values
    .resolve(expr)
    .some(
      ({ node }) =>
        ts.isObjectLiteralExpression(node) &&
        node.properties.length > 0 &&
        node.properties.every(
          (p) => !ts.isSpreadAssignment(p) && DRIVER_OPTIONS.test(propertyNameText(p.name) ?? ''),
        ),
    );

/** `{ projection: { name: 1 }, sort: { createdAt: -1 } }` */
function optionFields(ctx: ExtractContext, expr: ts.Expression, out: Set<string>): void {
  for (const value of ctx.values.resolve(expr)) {
    if (!ts.isObjectLiteralExpression(value.node)) continue;
    for (const option of ['projection', 'sort', 'select']) addMember(ctx, value, option, out);
  }
}

/** `[{ updateOne: { filter, update } }, { insertOne: { document } }]` */
function bulkFields(ctx: ExtractContext, expr: ts.Expression, out: Set<string>): void {
  for (const list of ctx.values.resolve(expr)) {
    if (!ts.isArrayLiteralExpression(list.node)) continue;
    for (const operation of list.node.elements.flatMap((e) => ctx.values.resolve(e, list.env))) {
      const inner = ts.isObjectLiteralExpression(operation.node)
        ? operation.node.properties[0]
        : undefined;
      if (!inner || !ts.isPropertyAssignment(inner)) continue;
      for (const body of ctx.values.resolve(inner.initializer, operation.env)) {
        for (const part of ['filter', 'update', 'document', 'replacement'])
          addMember(ctx, body, part, out);
      }
    }
  }
}

function addMember(ctx: ExtractContext, value: Value, name: string, out: Set<string>): void {
  for (const member of ctx.values.member(value, name)) {
    if (!member.absent && !member.external && ts.isExpression(member.node)) {
      fieldNames(ctx, member.node, member.env, out);
    }
  }
}
