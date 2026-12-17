import {
  isAlias,
  isMap,
  isScalar,
  isSeq,
  LineCounter,
  parseDocument,
  type Document,
  type Node as YamlNode,
} from 'yaml';
import {
  HTTP_METHODS,
  shapeToString,
  type HttpMethod,
  type Shape,
  type ShapeProperty,
  type SourceLocation,
} from '@bifrost/shared';
import type { EndpointInfo } from '../../types';
import { joinRoutePaths, normalizeRoutePath, toPosix } from '../../util/paths';
import type { ExtractContext } from '../core/context';
import { assignProperty, objectShape, UNKNOWN, unionOf } from '../core/shapeOps';

/**
 * Applies the OpenAPI document named in `config.api.openapi`. It declares contracts
 * authoritatively, so its responses replace inferred ones (`responseSource: 'declared'`).
 *
 * Documents are read through the YAML syntax tree: JSON is a subset of YAML, and the tree gives the
 * exact line of every field. When the code visibly sends something else than the document declares,
 * that drift is reported, because a stale document would otherwise hide a breaking change.
 */

const MAX_DEPTH = 12;
const MAX_NODES = 20_000;
const MAX_CHARS = 3_000_000;

export function applyOpenApi(ctx: ExtractContext, endpoints: EndpointInfo[]): EndpointInfo[] {
  const configured = ctx.config?.api.openapi;
  if (!configured) return endpoints;
  const file = toPosix(configured);
  const problem = (message: string, line = 1) =>
    ctx.sink.add('warning', 'config_invalid', message, { repoKey: ctx.repoKey, file, line });
  const text = ctx.files.get(file);
  if (text === undefined) {
    ctx.sink.add(
      'warning',
      'config_invalid',
      `The OpenAPI document ${file} named in bifrost.config.json was not found.`,
    );
    return endpoints;
  }
  if (text.length > MAX_CHARS) {
    problem(`The OpenAPI document ${file} is too large and was ignored.`);
    return endpoints;
  }
  const reader = OpenApiReader.parse(text, ctx.repoKey, file);
  if (!reader) {
    problem(`The OpenAPI document ${file} could not be parsed and was ignored.`);
    return endpoints;
  }
  const componentKey =
    ctx.componentOf(file) ?? ctx.config?.components.find((c) => c.kind === 'backend')?.id;
  const declared = new Map(reader.operations().map((o) => [`${o.method} ${o.path}`, o]));
  const out = endpoints.map((endpoint): EndpointInfo => {
    const key = `${endpoint.method} ${endpoint.path}`;
    const operation = declared.get(key);
    declared.delete(key);
    // A document that does not describe the body cannot overrule what the code shows.
    if (!operation?.response || operation.response.kind === 'unknown') return endpoint;
    reportDrift(ctx, endpoint, operation.response);
    return {
      ...endpoint,
      response: operation.response,
      responseSource: 'declared',
      responseLocation: operation.location,
      responseDependsOn: [...new Set([...endpoint.responseDependsOn, file])].sort(),
    };
  });
  for (const operation of declared.values()) {
    out.push({
      repoKey: ctx.repoKey,
      ...(componentKey ? { componentKey } : {}),
      method: operation.method,
      path: operation.path,
      rawPath: operation.rawPath,
      handlerFile: file,
      location: operation.location,
      response: operation.response ?? UNKNOWN,
      responseSource: operation.response ? 'declared' : 'unknown',
      ...(operation.response ? { responseLocation: operation.location } : {}),
      responseDependsOn: [file],
    });
  }
  return out.sort((a, b) =>
    a.path === b.path ? (a.method < b.method ? -1 : 1) : a.path < b.path ? -1 : 1,
  );
}

function reportDrift(ctx: ExtractContext, endpoint: EndpointInfo, declared: Shape): void {
  if (endpoint.response?.kind !== 'object' || declared.kind !== 'object') return;
  const sent = endpoint.response.properties ?? {};
  const missing = Object.entries(declared.properties ?? {})
    .filter(([name, p]) => !p.optional && !(name in sent))
    .map(([name]) => name);
  if (missing.length === 0) return;
  ctx.sink.add(
    'warning',
    'unknown_response_type',
    `${endpoint.method} ${endpoint.path}: the OpenAPI document requires ${missing.join(', ')}, but the code sends ${shapeToString(endpoint.response).slice(0, 200)}.`,
    endpoint.responseLocation ?? endpoint.location,
  );
}

interface Operation {
  method: HttpMethod;
  path: string;
  rawPath: string;
  response?: Shape;
  location: SourceLocation;
}

class OpenApiReader {
  private nodes = 0;

  private constructor(
    private readonly document: Document.Parsed,
    private readonly lines: LineCounter,
    private readonly repoKey: string,
    private readonly file: string,
  ) {}

  static parse(text: string, repoKey: string, file: string): OpenApiReader | undefined {
    const lines = new LineCounter();
    try {
      const document = parseDocument(text, {
        lineCounter: lines,
        strict: false,
        uniqueKeys: false,
      });
      return isMap(document.contents)
        ? new OpenApiReader(document, lines, repoKey, file)
        : undefined;
    } catch {
      return undefined; // deeply nested or otherwise hostile input
    }
  }

  operations(): Operation[] {
    const root = this.document.contents as YamlNode;
    const base = this.basePath(root);
    const out: Operation[] = [];
    for (const [rawPath, item] of this.entries(this.get(root, 'paths'))) {
      if (!rawPath.startsWith('/')) continue;
      for (const [verb, operation] of this.entries(this.deref(item.value))) {
        const method = verb.toUpperCase() as HttpMethod;
        if (!HTTP_METHODS.includes(method) || method === 'ALL') continue;
        this.nodes = 0;
        const response = this.successResponse(this.deref(operation.value));
        out.push({
          method,
          path: joinRoutePaths(base, normalizeRoutePath(rawPath)),
          rawPath,
          location: this.locate(operation.key),
          ...(response ? { response } : {}),
        });
      }
    }
    return out;
  }

  /** Path part of the first server URL (OpenAPI 3) or `basePath` (Swagger 2). */
  private basePath(root: YamlNode): string {
    const legacy = this.text(this.get(root, 'basePath'));
    if (legacy) return legacy;
    const servers = this.deref(this.get(root, 'servers'));
    const first = isSeq(servers) ? this.deref(servers.items[0] as YamlNode) : undefined;
    const url = this.text(this.get(first, 'url')) ?? '';
    return url.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/]*/i, '') || '/';
  }

  private successResponse(operation: YamlNode | undefined): Shape | undefined {
    const shapes: Shape[] = [];
    let fallback: YamlNode | undefined;
    let isEmpty = false;
    for (const [status, entry] of this.entries(this.get(operation, 'responses'))) {
      if (!/^2(?:\d\d|XX)$/i.test(status) && status !== 'default') continue;
      const response = this.deref(entry.value);
      const content = this.entries(this.get(response, 'content'));
      const media = content.find(([type]) => /json/i.test(type));
      const schema =
        this.get(response, 'schema') ?? (media ? this.get(media[1].value, 'schema') : undefined);
      if (status === 'default') fallback = schema;
      else if (schema) shapes.push(this.schema(schema, []));
      else if (/^20[45]$/.test(status)) isEmpty = true;
      // Documents often omit the body of a 200, so a missing schema is a gap and not "no body".
      else shapes.push(UNKNOWN);
    }
    if (shapes.length > 0) return unionOf(shapes);
    if (isEmpty) return { kind: 'null' };
    // `default` usually describes errors; it only counts when no success response is declared.
    return fallback ? this.schema(fallback, []) : undefined;
  }

  private schema(input: YamlNode | undefined, trail: readonly YamlNode[]): Shape {
    const node = this.deref(input);
    if (
      !node ||
      !isMap(node) ||
      trail.includes(node) ||
      trail.length > MAX_DEPTH ||
      ++this.nodes > MAX_NODES
    ) {
      return UNKNOWN;
    }
    const next = [...trail, node];
    const reference = isMap(input) ? this.text(this.get(input, '$ref')) : undefined;
    const typeName = reference?.split('/').at(-1);
    const shape = this.schemaBody(node, next);
    const nullable = this.scalar(this.get(node, 'nullable')) === true;
    const named =
      typeName && (shape.kind === 'object' || shape.kind === 'union')
        ? { ...shape, typeName }
        : shape;
    return nullable ? (unionOf([named, { kind: 'null' }]) ?? UNKNOWN) : named;
  }

  private schemaBody(node: YamlNode, trail: readonly YamlNode[]): Shape {
    const list = (key: string): YamlNode[] => {
      const value = this.deref(this.get(node, key));
      return isSeq(value) ? (value.items as YamlNode[]) : [];
    };
    const constant = this.scalar(this.get(node, 'const'));
    const values =
      constant === undefined ? list('enum').map((n) => this.scalar(this.deref(n))) : [constant];
    if (values.length > 0) {
      return (
        unionOf(
          values.map((v) =>
            v === null
              ? { kind: 'null' }
              : isLiteral(v)
                ? { kind: 'literal', literal: v }
                : UNKNOWN,
          ),
        ) ?? UNKNOWN
      );
    }
    const alternatives = [...list('oneOf'), ...list('anyOf')];
    if (alternatives.length > 0)
      return unionOf(alternatives.map((a) => this.schema(a, trail))) ?? UNKNOWN;
    const parts = list('allOf');
    if (parts.length > 0) {
      const merged = new Map<string, ShapeProperty>();
      const own = this.get(node, 'properties') ? [this.objectSchema(node, trail)] : [];
      for (const part of [...parts.map((p) => this.schema(p, trail)), ...own]) {
        if (part.kind !== 'object') return UNKNOWN;
        for (const [name, property] of Object.entries(part.properties ?? {}))
          assignProperty(merged, name, property);
      }
      return objectShape(merged);
    }
    const typeNode = this.deref(this.get(node, 'type'));
    const types = isSeq(typeNode)
      ? typeNode.items.map((t) => this.text(t as YamlNode))
      : [this.text(typeNode)];
    return unionOf(types.map((t) => this.typed(t, node, trail))) ?? UNKNOWN;
  }

  private typed(type: string | undefined, node: YamlNode, trail: readonly YamlNode[]): Shape {
    switch (type) {
      case 'string':
      case 'boolean':
      case 'number':
      case 'null':
        return { kind: type };
      case 'integer':
        return { kind: 'number' };
      case 'array':
        return { kind: 'array', element: this.schema(this.get(node, 'items'), trail) };
      default:
        return type === 'object' || this.get(node, 'properties')
          ? this.objectSchema(node, trail)
          : UNKNOWN;
    }
  }

  private objectSchema(node: YamlNode, trail: readonly YamlNode[]): Shape {
    const properties = this.entries(this.get(node, 'properties'));
    if (properties.length === 0) return UNKNOWN; // a free-form object says nothing about its fields
    const requiredNode = this.deref(this.get(node, 'required'));
    const required = new Set(
      isSeq(requiredNode) ? requiredNode.items.map((i) => this.text(i as YamlNode)) : [],
    );
    return objectShape(
      properties.map(([name, { key, value }]): [string, ShapeProperty] => [
        name,
        {
          shape: this.schema(value, trail),
          optional: !required.has(name),
          location: this.locate(key),
        },
      ]),
    );
  }

  /** Follow YAML aliases and local `$ref` pointers. External documents are not loaded. */
  private deref(node: YamlNode | undefined | null): YamlNode | undefined {
    let current = node ?? undefined;
    for (let hop = 0; current && hop < 20; hop++) {
      if (isAlias(current)) {
        current = current.resolve(this.document) as YamlNode | undefined;
        continue;
      }
      const pointer = isMap(current) ? this.text(this.get(current, '$ref')) : undefined;
      if (pointer === undefined) return current;
      if (!pointer.startsWith('#/')) return undefined;
      let target: YamlNode | undefined = this.document.contents as YamlNode;
      for (const part of pointer.slice(2).split('/')) {
        target = this.get(target, part.replace(/~1/g, '/').replace(/~0/g, '~'));
      }
      current = target;
    }
    return undefined;
  }

  private get(node: YamlNode | undefined | null, key: string): YamlNode | undefined {
    if (!isMap(node)) return undefined;
    return (node.items.find((i) => String(this.scalar(i.key as YamlNode)) === key)?.value ??
      undefined) as YamlNode | undefined;
  }

  private entries(
    input: YamlNode | undefined,
  ): Array<[string, { key: YamlNode; value: YamlNode }]> {
    const node = this.deref(input);
    if (!isMap(node)) return [];
    return node.items.map((i) => [
      String(this.scalar(i.key as YamlNode)),
      { key: i.key as YamlNode, value: i.value as YamlNode },
    ]);
  }

  private scalar(node: YamlNode | undefined | null): unknown {
    return isScalar(node) ? node.value : undefined;
  }

  private text(node: YamlNode | undefined | null): string | undefined {
    const value = this.scalar(node);
    return typeof value === 'string' ? value : undefined;
  }

  private locate(node: YamlNode): SourceLocation {
    const { line, col } = this.lines.linePos(node.range?.[0] ?? 0);
    return {
      repoKey: this.repoKey,
      file: this.file,
      line: Math.max(1, line),
      column: Math.max(1, col),
    };
  }
}

const isLiteral = (value: unknown): value is string | number | boolean =>
  typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
