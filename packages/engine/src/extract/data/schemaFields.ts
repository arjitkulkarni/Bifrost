import ts from 'typescript6';
import type { DbModelInfo } from '../../types';
import { lastName, memberAccess, propertyNameText, unwrap } from '../core/ast';
import { constantsOf } from '../core/constants';
import type { ExtractContext } from '../core/context';
import type { TemplateEvaluator } from '../core/templates';
import { externalMember, type Env, type Value } from '../core/values';

/**
 * Reads the fields of a Mongoose schema. Nested documents and arrays of documents are listed with
 * the dot paths MongoDB itself uses, so a migration of `address.city` finds its declaration.
 */

export type ModelFields = DbModelInfo['fields'];

export interface SchemaNode {
  node: ts.NewExpression;
  env?: Env;
}

const MAX_NESTING = 6;

export class SchemaReader {
  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
  ) {}

  /** The `new Schema(…)` expressions a value comes from. */
  find(expr: ts.Expression, env: Env | undefined): SchemaNode[] {
    return this.ctx.values.resolve(expr, env).flatMap((value) => {
      if (!ts.isNewExpression(value.node)) return [];
      const external = this.ctx.values.externalOf(value.node.expression, value.env);
      const isSchema = external?.module === 'mongoose' && externalMember(external) === 'Schema';
      return isSchema ? [{ node: value.node, ...(value.env ? { env: value.env } : {}) }] : [];
    });
  }

  /** Adds the declared fields to `fields` and returns the collection name the schema sets, if any. */
  read(schema: SchemaNode, fields: ModelFields): string | undefined {
    const definition = schema.node.arguments?.[0];
    if (definition) this.readFields(definition, schema.env, '', fields, 0);
    const fromOptions = this.readOptions(schema, fields);
    return this.readStatements(schema, fields) ?? fromOptions;
  }

  /** `{ collection, timestamps }` from the second constructor argument. */
  private readOptions(schema: SchemaNode, fields: ModelFields): string | undefined {
    const options = schema.node.arguments?.[1];
    for (const value of options ? this.ctx.values.resolve(options, schema.env) : []) {
      if (!ts.isObjectLiteralExpression(value.node)) continue;
      for (const stamps of this.ctx.values.member(value, 'timestamps')) {
        if (!stamps.absent) this.addTimestamps(stamps, fields);
      }
      for (const name of this.ctx.values.member(value, 'collection')) {
        if (ts.isStringLiteralLike(name.node)) return name.node.text;
      }
    }
    return undefined;
  }

  private addTimestamps(stamps: Value, fields: ModelFields): void {
    if (stamps.node.kind === ts.SyntaxKind.FalseKeyword) return;
    for (const key of ['createdAt', 'updatedAt']) {
      const custom = ts.isObjectLiteralExpression(stamps.node)
        ? this.ctx.values.member(stamps, key).find((v) => !v.absent)
        : undefined;
      if (custom?.node.kind === ts.SyntaxKind.FalseKeyword) continue;
      const name = custom && ts.isStringLiteralLike(custom.node) ? custom.node.text : key;
      fields[name] ??= { type: 'Date', required: false };
    }
  }

  /** `schema.add({ … })` and `schema.set('collection', 'people')` after construction. */
  private readStatements(schema: SchemaNode, fields: ModelFields): string | undefined {
    const variable = schema.node.parent;
    if (!ts.isVariableDeclaration(variable) || !ts.isIdentifier(variable.name)) return undefined;
    const symbol = this.ctx.checker.getSymbolAtLocation(variable.name);
    let collection: string | undefined;
    for (const use of symbol ? this.ctx.references.ofSymbol(symbol, variable.name.text) : []) {
      const access = memberAccess(use.parent);
      const call = use.parent.parent as ts.Node | undefined;
      if (
        access?.target !== use ||
        !call ||
        !ts.isCallExpression(call) ||
        call.expression !== use.parent
      )
        continue;
      const [first, second] = call.arguments;
      if (access.name === 'add' && first) this.readFields(first, schema.env, '', fields, 0);
      if (
        access.name === 'set' &&
        first &&
        second &&
        ts.isStringLiteralLike(first) &&
        first.text === 'collection'
      ) {
        collection = this.templates.constants(second)?.[0];
      }
    }
    return collection;
  }

  private readFields(
    expr: ts.Expression,
    env: Env | undefined,
    prefix: string,
    fields: ModelFields,
    depth: number,
  ): void {
    if (depth > MAX_NESTING) return;
    for (const value of this.ctx.values.resolve(expr, env)) {
      if (!ts.isObjectLiteralExpression(value.node)) continue;
      for (const property of value.node.properties) {
        if (ts.isSpreadAssignment(property)) {
          this.readFields(property.expression, value.env, prefix, fields, depth + 1);
          continue;
        }
        const key = propertyNameText(property.name);
        if (key === undefined) continue;
        if (ts.isPropertyAssignment(property)) {
          this.readField(prefix + key, property.initializer, value.env, fields, depth);
        } else if (ts.isShorthandPropertyAssignment(property)) {
          this.readField(prefix + key, property.name, value.env, fields, depth);
        }
      }
    }
  }

  private readField(
    path: string,
    expr: ts.Expression,
    env: Env | undefined,
    fields: ModelFields,
    depth: number,
  ): void {
    const value = this.ctx.values.resolve(expr, env)[0];
    if (!value || !ts.isObjectLiteralExpression(value.node)) {
      fields[path] = { type: value ? this.typeName(value, 0) : 'unknown', required: false };
      this.readNested(expr, env, path, fields, depth);
      return;
    }
    const type = this.ctx.values.member(value, 'type').find((v) => !v.absent);
    // In `{ type: { type: String }, coordinates: [Number] }` "type" is an ordinary field.
    const isFieldOptions =
      type !== undefined && !(ts.isObjectLiteralExpression(type.node) && has(type.node, 'type'));
    if (isFieldOptions) {
      fields[path] = { type: this.typeName(type, 0), required: this.isRequired(value) };
      if (!type.external && ts.isExpression(type.node))
        this.readNested(type.node, type.env, path, fields, depth);
      return;
    }
    fields[path] = { type: 'Object', required: false };
    this.readFields(value.node, value.env, `${path}.`, fields, depth + 1);
  }

  /** Fields of a sub-document or of the documents in an array. */
  private readNested(
    expr: ts.Expression,
    env: Env | undefined,
    path: string,
    fields: ModelFields,
    depth: number,
  ): void {
    const inner = unwrap(expr);
    const element = ts.isArrayLiteralExpression(inner) ? inner.elements[0] : inner;
    if (!element) return;
    const schemas = this.find(element, env);
    for (const schema of schemas) {
      const definition = schema.node.arguments?.[0];
      if (definition) this.readFields(definition, schema.env, `${path}.`, fields, depth + 1);
    }
    const literal = unwrap(element);
    if (schemas.length === 0 && ts.isObjectLiteralExpression(literal) && !has(literal, 'type')) {
      this.readFields(literal, env, `${path}.`, fields, depth + 1);
    }
  }

  /** `true` and `[true, 'message']`; a function decides per document, so it does not count. */
  private isRequired(options: Value): boolean {
    return this.ctx.values.member(options, 'required').some(({ node, env, absent }) => {
      if (absent) return false;
      const first = ts.isArrayLiteralExpression(node) ? node.elements[0] : undefined;
      return first
        ? constantsOf(this.ctx, first, env).known.includes(true)
        : node.kind === ts.SyntaxKind.TrueKeyword;
    });
  }

  /** `String`, `Schema.Types.ObjectId` → `ObjectId`, `[String]` → `[String]`, sub-schema → `Object`. */
  private typeName(value: Value, depth: number): string {
    const { node, env, external } = value;
    if (external) return external.path.at(-1) ?? 'unknown';
    if (ts.isArrayLiteralExpression(node)) {
      const element = node.elements[0] && this.ctx.values.resolve(node.elements[0], env)[0];
      if (!element || depth > MAX_NESTING) return '[Mixed]';
      const inner = ts.isObjectLiteralExpression(element.node)
        ? this.ctx.values.member(element, 'type').find((v) => !v.absent)
        : element;
      return `[${inner ? this.typeName(inner, depth + 1) : 'Object'}]`;
    }
    if (ts.isNewExpression(node) || ts.isObjectLiteralExpression(node)) return 'Object';
    if (ts.isStringLiteralLike(node))
      return node.text.slice(0, 1).toUpperCase() + node.text.slice(1);
    // `String` and `Date` resolve to their declarations in the embedded library.
    const { name } = node as ts.NamedDeclaration;
    if (name && ts.isIdentifier(name)) return name.text;
    return (ts.isExpression(node) ? lastName(node) : undefined) ?? 'unknown';
  }
}

const has = (node: ts.ObjectLiteralExpression, name: string): boolean =>
  node.properties.some((p) => !ts.isSpreadAssignment(p) && propertyNameText(p.name) === name);
