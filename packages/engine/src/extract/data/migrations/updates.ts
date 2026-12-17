import ts from 'typescript6';
import { propertyNameText, unwrap } from '../../core/ast';
import type { ExtractContext } from '../../core/context';
import type { TemplateEvaluator } from '../../core/templates';
import type { Env, Value } from '../../core/values';
import type { OperationRecorder } from './recorder';

/**
 * Translates MongoDB update documents and update pipelines into field-level operations. What
 * cannot be read becomes an `unknown` operation instead of being left out.
 */

/** Operators that change values in place. `true`: existing values are removed by them. */
const VALUE_OPERATORS = new Map<string, boolean>([
  ['$inc', false],
  ['$mul', false],
  ['$min', false],
  ['$max', false],
  ['$push', false],
  ['$addToSet', false],
  ['$currentDate', false],
  ['$bit', false],
  ['$pull', true],
  ['$pullAll', true],
  ['$pop', true],
]);

/** Aggregation operators that convert a value, and the type they produce. */
const CONVERSIONS = new Map<string, string>([
  ['$toString', 'string'],
  ['$toInt', 'int'],
  ['$toLong', 'long'],
  ['$toDouble', 'double'],
  ['$toDecimal', 'decimal'],
  ['$toBool', 'bool'],
  ['$toDate', 'date'],
  ['$toObjectId', 'objectId'],
]);

interface Entry {
  /** `undefined` when the key is computed from something that is not constant. */
  key: string | undefined;
  node: ts.ObjectLiteralElementLike;
  value?: ts.Expression;
  env?: Env;
}

export class UpdateReader {
  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
    private readonly recorder: OperationRecorder,
  ) {}

  /** Operations of `updateMany(filter, update)` and its relatives. */
  read(
    collection: string | undefined,
    site: ts.Node,
    filter: ts.Expression | undefined,
    update: ts.Expression | undefined,
    env: Env | undefined,
  ): void {
    const values = update ? this.ctx.values.resolve(update, env) : [];
    if (values.length === 0) this.recorder.add('unknown', site);
    const missing = this.fieldsKnownToBeMissing(filter, env);
    for (const value of values) {
      if (ts.isObjectLiteralExpression(value.node)) this.document(collection, site, value, missing);
      else if (ts.isArrayLiteralExpression(value.node))
        this.pipeline(collection, site, value, missing);
      else this.recorder.add('unknown', site, { collection });
    }
  }

  /** `{ $rename: { name: 'fullName' }, $set: { … } }` */
  private document(
    collection: string | undefined,
    site: ts.Node,
    update: Value,
    missing: ReadonlySet<string>,
  ): void {
    const entries = this.entries(update);
    if (entries.length === 0) return;
    if (entries.every((e) => e.key !== undefined && !e.key.startsWith('$'))) {
      // No operators: the document is replaced as a whole.
      this.recorder.add('updateData', site, { collection, destructive: true });
      return;
    }
    for (const operator of entries) {
      const name = operator.key;
      const fields = operator.value && this.entriesOf(operator.value, operator.env);
      if (name === undefined || !name.startsWith('$') || !fields) {
        this.recorder.add('unknown', operator.node, { collection });
        continue;
      }
      for (const field of fields) this.operator(collection, name, field, missing);
    }
  }

  private operator(
    collection: string | undefined,
    operator: string,
    entry: Entry,
    missing: ReadonlySet<string>,
  ): void {
    const { key: field, node } = entry;
    const removes = VALUE_OPERATORS.get(operator);
    if (field === undefined) this.recorder.add('unknown', node, { collection });
    else if (operator === '$rename') {
      const to = entry.value && this.templates.constants(entry.value, entry.env)?.[0];
      this.recorder.add('renameField', node, { collection, field, to });
    } else if (operator === '$unset') this.recorder.add('dropField', node, { collection, field });
    else if (operator === '$set' || operator === '$setOnInsert')
      this.assignment(collection, field, node, missing);
    else if (removes !== undefined)
      this.recorder.add('updateData', node, { collection, field, destructive: removes });
    else this.recorder.add('unknown', node, { collection });
  }

  private assignment(
    collection: string | undefined,
    field: string,
    node: ts.Node,
    missing: ReadonlySet<string>,
  ): void {
    this.recorder.add(missing.has(field) ? 'addField' : 'updateData', node, { collection, field });
  }

  /** `[{ $set: { age: { $toInt: '$age' } } }, { $unset: 'name' }]` */
  private pipeline(
    collection: string | undefined,
    site: ts.Node,
    update: Value,
    missing: ReadonlySet<string>,
  ): void {
    for (const element of (update.node as ts.ArrayLiteralExpression).elements) {
      const stages = ts.isSpreadElement(element) ? undefined : this.entriesOf(element, update.env);
      if (!stages || stages.length === 0) {
        this.recorder.add('unknown', element, { collection });
        continue;
      }
      for (const stage of stages) this.stage(collection, site, stage, missing);
    }
  }

  private stage(
    collection: string | undefined,
    site: ts.Node,
    stage: Entry,
    missing: ReadonlySet<string>,
  ): void {
    if (stage.key === '$unset' && stage.value) {
      const removed = this.fieldList(stage.value, stage.env);
      for (const field of removed ?? [])
        this.recorder.add('dropField', stage.node, { collection, field });
      if (!removed) this.recorder.add('unknown', stage.node, { collection });
      return;
    }
    const fields =
      (stage.key === '$set' || stage.key === '$addFields') && stage.value
        ? this.entriesOf(stage.value, stage.env)
        : undefined;
    if (!fields) {
      // `$project` and `$replaceWith` drop whatever they do not mention.
      this.recorder.add('unknown', stage.key === undefined ? site : stage.node, { collection });
      return;
    }
    for (const { key: field, node, value, env } of fields) {
      if (field === undefined) {
        this.recorder.add('unknown', node, { collection });
        continue;
      }
      const to = value && this.conversion(value, env, field);
      if (to) this.recorder.add('changeType', node, { collection, field, to });
      else this.assignment(collection, field, node, missing);
    }
  }

  /** The new type when `value` converts the field's own value, e.g. `{ $toInt: '$age' }`. */
  private conversion(
    value: ts.Expression,
    env: Env | undefined,
    field: string,
  ): string | undefined {
    const [entry, ...rest] = this.entriesOf(value, env) ?? [];
    if (!entry?.value || rest.length > 0) return undefined;
    if (entry.key === '$convert') {
      const options = this.entriesOf(entry.value, entry.env) ?? [];
      const text = (name: string) => {
        const option = options.find((o) => o.key === name);
        return option?.value && this.templates.constants(option.value, option.env)?.[0];
      };
      return text('input') === `$${field}` ? text('to') : undefined;
    }
    const type = CONVERSIONS.get(entry.key ?? '');
    return type && this.templates.constants(entry.value, entry.env)?.[0] === `$${field}`
      ? type
      : undefined;
  }

  /** `'name'` or `['name', 'email']` */
  private fieldList(expr: ts.Expression, env: Env | undefined): string[] | undefined {
    const list = this.ctx.values.resolve(expr, env)[0];
    const elements =
      list && ts.isArrayLiteralExpression(list.node) ? [...list.node.elements] : [expr];
    const names = elements.map((e) => this.templates.constants(e, list?.env ?? env)?.[0]);
    return names.every((n) => n !== undefined) ? names : undefined;
  }

  /** Fields the filter requires to be absent: `{ plan: { $exists: false } }` or `{ plan: null }`. */
  private fieldsKnownToBeMissing(
    filter: ts.Expression | undefined,
    env: Env | undefined,
  ): Set<string> {
    const missing = new Set<string>();
    for (const entry of (filter && this.entriesOf(filter, env)) ?? []) {
      if (entry.key === undefined || !entry.value) continue;
      const value = unwrap(entry.value);
      if (value.kind === ts.SyntaxKind.NullKeyword) missing.add(entry.key);
      const exists = this.entriesOf(value, entry.env)?.find((e) => e.key === '$exists')?.value;
      if (exists && unwrap(exists).kind === ts.SyntaxKind.FalseKeyword) missing.add(entry.key);
    }
    return missing;
  }

  entriesOf(expr: ts.Expression, env: Env | undefined): Entry[] | undefined {
    const values = this.ctx.values.resolve(expr, env);
    if (values.length === 0 || !values.every((v) => ts.isObjectLiteralExpression(v.node)))
      return undefined;
    return values.flatMap((v) => this.entries(v));
  }

  private entries({ node, env }: Value): Entry[] {
    return (node as ts.ObjectLiteralExpression).properties.flatMap((property): Entry[] => {
      const scope = env ? { env } : {};
      if (ts.isSpreadAssignment(property)) {
        return (
          this.entriesOf(property.expression, env) ?? [{ key: undefined, node: property, ...scope }]
        );
      }
      const { name } = property;
      const computed = ts.isComputedPropertyName(name)
        ? this.templates.constants(name.expression, env)?.[0]
        : undefined;
      const value = ts.isPropertyAssignment(property)
        ? property.initializer
        : ts.isShorthandPropertyAssignment(property)
          ? property.name
          : undefined;
      return [
        {
          key: computed ?? propertyNameText(name),
          node: property,
          ...(value ? { value } : {}),
          ...scope,
        },
      ];
    });
  }
}
