import { z } from 'zod';
import { aiAnalysisOutputSchema } from '@bifrost/shared';

/**
 * JSON Schema for xAI structured outputs, derived from the shared Zod contract.
 *
 * Why a transform: xAI strict structured outputs require every object to declare
 * `additionalProperties: false` and to list *every* property in `required`, and several JSON
 * Schema keywords are accepted but not enforced (or rejected outright). Rather than hand-writing
 * a second schema that drifts from `aiAnalysisOutputSchema`, we generate it with Zod 4's
 * `z.toJSONSchema` and post-process it:
 *   - objects: `additionalProperties: false`, `required` = all property keys; properties that
 *     were optional become nullable so the model can still omit a value (as `null`);
 *   - unenforced/unsupported keywords are stripped (`$schema`, string/array length bounds,
 *     `pattern`, `format`, `uniqueItems`, `multipleOf`, `default`, conditionals, …);
 *   - `oneOf` becomes `anyOf` (the supported union keyword).
 * Because the constraints that were stripped are not enforced upstream, the model output is
 * ALWAYS re-validated with the Zod schema (see validate.ts); limits are also stated in the prompt.
 */

export const AI_OUTPUT_SCHEMA_NAME = 'bifrost_integration_analysis';

/** Keywords removed from the generated schema. */
export const STRIPPED_KEYWORDS: ReadonlySet<string> = new Set([
  '$schema',
  '$id',
  'pattern',
  'format',
  'minLength',
  'maxLength',
  'minItems',
  'maxItems',
  'uniqueItems',
  'multipleOf',
  'default',
  'minProperties',
  'maxProperties',
  'patternProperties',
  'propertyNames',
  'contains',
  'minContains',
  'maxContains',
  'if',
  'then',
  'else',
  'dependentRequired',
  'dependentSchemas',
  'examples',
]);

type JsonSchema = Record<string, unknown>;

const isObject = (v: unknown): v is JsonSchema =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Make a property schema accept `null` (used for properties that were optional). */
function makeNullable(schema: JsonSchema): JsonSchema {
  const type = schema.type;
  if (typeof type === 'string') {
    if (type === 'null') return schema;
    const out: JsonSchema = { ...schema, type: [type, 'null'] };
    if (Array.isArray(schema.enum) && !schema.enum.includes(null))
      out.enum = [...schema.enum, null];
    return out;
  }
  if (Array.isArray(type)) {
    if (type.includes('null')) return schema;
    const out: JsonSchema = { ...schema, type: [...type, 'null'] };
    if (Array.isArray(schema.enum) && !schema.enum.includes(null))
      out.enum = [...schema.enum, null];
    return out;
  }
  if (Array.isArray(schema.anyOf)) {
    const hasNull = schema.anyOf.some((s) => isObject(s) && s.type === 'null');
    return hasNull ? schema : { ...schema, anyOf: [...schema.anyOf, { type: 'null' }] };
  }
  return { anyOf: [schema, { type: 'null' }] };
}

/** Recursively rewrite a JSON Schema node into the strict subset described above. */
export function toStrictJsonSchema(node: unknown): JsonSchema {
  return transformNode(node) as JsonSchema;
}

function transformNode(node: unknown): unknown {
  if (Array.isArray(node)) return node.map(transformNode);
  if (!isObject(node)) return node;

  const out: JsonSchema = {};
  for (const [key, value] of Object.entries(node)) {
    if (STRIPPED_KEYWORDS.has(key)) continue;
    switch (key) {
      case 'properties':
      case '$defs':
      case 'definitions': {
        // Maps of name → schema: transform each schema, never the map itself.
        const map: JsonSchema = {};
        for (const [name, child] of Object.entries(isObject(value) ? value : {}))
          map[name] = transformNode(child);
        out[key] = map;
        break;
      }
      case 'oneOf':
        out.anyOf = transformNode(value);
        break;
      case 'items':
      case 'prefixItems':
      case 'anyOf':
      case 'allOf':
      case 'not':
        out[key] = transformNode(value);
        break;
      case 'additionalProperties':
        // Replaced below for objects with properties; kept (transformed) for record-like objects.
        out[key] = isObject(value) ? transformNode(value) : value;
        break;
      default:
        out[key] = value;
    }
  }

  const isObjectSchema = out.type === 'object' || isObject(out.properties);
  if (isObjectSchema) {
    const properties = isObject(out.properties) ? out.properties : {};
    const originallyRequired = new Set(
      Array.isArray(node.required) ? node.required.map(String) : [],
    );
    for (const [name, child] of Object.entries(properties)) {
      if (!originallyRequired.has(name) && isObject(child)) properties[name] = makeNullable(child);
    }
    out.properties = properties;
    out.required = Object.keys(properties);
    out.additionalProperties = false;
  }
  return out;
}

/** List every stripped keyword still present anywhere in a schema (empty for a strict schema). */
export function findStrippedKeywords(node: unknown, path = '#'): string[] {
  if (Array.isArray(node)) return node.flatMap((n, i) => findStrippedKeywords(n, `${path}/${i}`));
  if (!isObject(node)) return [];
  const found: string[] = [];
  for (const [key, value] of Object.entries(node)) {
    if (STRIPPED_KEYWORDS.has(key)) found.push(`${path}/${key}`);
    if (key === 'properties' || key === '$defs' || key === 'definitions') {
      for (const [name, child] of Object.entries(isObject(value) ? value : {})) {
        found.push(...findStrippedKeywords(child, `${path}/${key}/${name}`));
      }
    } else if (typeof value === 'object' && value !== null) {
      found.push(...findStrippedKeywords(value, `${path}/${key}`));
    }
  }
  return found;
}

/** Build the strict schema for any Zod schema (exported for tests and future output types). */
export function strictJsonSchemaFor(schema: z.ZodType): JsonSchema {
  // z.toJSONSchema returns a typed JSONSchema object; it is plain JSON, so treating it as a
  // generic record at this library boundary is safe.
  const generated = z.toJSONSchema(schema, { target: 'draft-2020-12', io: 'output' }) as unknown;
  return toStrictJsonSchema(generated);
}

/** The schema sent to xAI with every explanation request. */
export const AI_OUTPUT_JSON_SCHEMA: Readonly<JsonSchema> =
  strictJsonSchemaFor(aiAnalysisOutputSchema);
