import ts from 'typescript6';
import type { DbModelInfo } from '../../types';
import { isFunctionNode, memberAccess, unwrap } from '../core/ast';
import { guardedCall, type ExtractContext } from '../core/context';
import { compareLocations, compareText, sourceRecord } from '../core/order';
import type { TemplateEvaluator } from '../core/templates';
import { externalMember, type Env, type Value } from '../core/values';
import { collectionNameFor } from './pluralize';
import { SchemaReader, type ModelFields } from './schemaFields';

/** Mongoose models: their name, the collection they use and the fields their schema declares. */

const MAX_WRAPPER_DEPTH = 3;

export class ModelFinder {
  readonly models: DbModelInfo[] = [];
  private readonly byName = new Map<string, DbModelInfo>();
  private readonly schemas: SchemaReader;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
  ) {
    this.schemas = new SchemaReader(ctx, templates);
    for (const call of ctx.index.calls) {
      guardedCall(ctx, call, () => {
        if (this.isModelCall(call)) this.register(call, call, undefined, 0);
      });
    }
    this.models.sort(
      (a, b) => compareLocations(a.location, b.location) || compareText(a.name, b.name),
    );
    for (const model of this.models)
      if (!this.byName.has(model.name)) this.byName.set(model.name, model);
  }

  /** The collection a resolved value stands for, when that value is a model. */
  collectionOf(value: Value): string | undefined {
    if (value.external) {
      // `mongoose.models.User`, or `mongoose.connection.models.User`
      const name = value.external.module === 'mongoose' ? value.external.path : [];
      return name.at(-2) === 'models' ? this.collectionNamed(name.at(-1)!) : undefined;
    }
    if (!ts.isCallExpression(value.node) || !value.node.arguments[0]) return undefined;
    const base = this.discriminatorBase(value.node);
    if (base) {
      for (const origin of this.ctx.values.resolve(base, value.env)) {
        const collection = this.collectionOf(origin);
        if (collection !== undefined) return collection;
      }
      return undefined;
    }
    if (!this.isModelCall(value.node)) return undefined;
    const name = this.templates.constants(value.node.arguments[0], value.env)?.[0];
    return name === undefined ? undefined : this.collectionNamed(name);
  }

  private collectionNamed(name: string): string {
    return this.byName.get(name)?.collection ?? collectionNameFor(name);
  }

  /** `mongoose.model('User', schema)`, `model('User', schema)`, `connection.model('User', schema)`. */
  private isModelCall(call: ts.CallExpression): boolean {
    const callee = unwrap(call.expression);
    const name = memberAccess(callee)?.name ?? (ts.isIdentifier(callee) ? callee.text : '');
    if (call.arguments.length === 0 || !/model$/i.test(name)) return false;
    const external = this.ctx.values.externalOf(callee);
    if (external) return external.module === 'mongoose' && externalMember(external) === 'model';
    // A connection is an opaque value, so the schema argument is what identifies the call.
    const schema = name === 'model' ? call.arguments[1] : undefined;
    return schema !== undefined && this.schemas.find(schema, undefined).length > 0;
  }

  /** `Base.discriminator('Admin', schema)` stores its documents in the collection of `Base`. */
  private discriminatorBase(call: ts.CallExpression): ts.Expression | undefined {
    const access = memberAccess(unwrap(call.expression));
    return access?.name === 'discriminator' ? access.target : undefined;
  }

  /** `site` is where the model is declared: the call itself, or the call of a helper around it. */
  private register(
    call: ts.CallExpression,
    site: ts.Node,
    env: Env | undefined,
    depth: number,
  ): void {
    const [nameArg, schemaArg, collectionArg] = call.arguments;
    // `mongoose.model('User')` only looks up a model that is declared elsewhere.
    if (!nameArg || !schemaArg) return;
    const names = this.templates.constants(nameArg, env);
    if (names) {
      for (const name of names) this.add(name, site, schemaArg, collectionArg, env);
      return;
    }
    const origin = this.templates.evaluate(nameArg, env)[0]?.[0];
    if (origin?.kind !== 'param' || depth >= MAX_WRAPPER_DEPTH) return;
    const fn = origin.param.parent;
    if (!isFunctionNode(fn)) return;
    for (const reference of this.ctx.references.ofFunction(fn)) {
      const use = reference.parent;
      if (!ts.isCallExpression(use) || use.expression !== reference) continue;
      this.register(call, use, this.ctx.values.bind(fn, use.arguments), depth + 1);
    }
  }

  private add(
    name: string,
    site: ts.Node,
    schemaArg: ts.Expression,
    collectionArg: ts.Expression | undefined,
    env: Env | undefined,
  ): void {
    const fields: ModelFields = sourceRecord();
    let collection = collectionArg && this.templates.constants(collectionArg, env)?.[0];
    for (const schema of this.schemas.find(schemaArg, env)) {
      const declared = this.schemas.read(schema, fields);
      collection ??= declared;
    }
    const location = this.ctx.program.locate(site);
    this.models.push({
      name,
      collection: collection ?? collectionNameFor(name),
      repoKey: this.ctx.repoKey,
      file: location.file,
      location,
      fields,
    });
  }
}
