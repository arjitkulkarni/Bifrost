import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { endpoint, extract, lineOf, structure } from './helpers';

describe('Next.js', () => {
  it('maps route handlers of the app directory', () => {
    const model = extract({
      'app/api/users/[id]/route.ts': `import { NextResponse } from 'next/server';
interface User { id: string; name: string }
declare function load(id: string): Promise<User | null>;
export async function GET(req: Request, { params }: { params: { id: string } }) {
  const user = await load(params.id);
  if (!user) return NextResponse.json({ error: 'missing' }, { status: 404 });
  return NextResponse.json(user);
}
export const DELETE = async () => new Response(null, { status: 204 });`,
      'src/app/(shop)/api/cart/route.ts': `export async function POST() { return Response.json({ ok: true }); }`,
    });
    expect(model.endpoints.map((e) => `${e.method} ${e.path}`)).toEqual([
      'POST /api/cart',
      'DELETE /api/users/:param',
      'GET /api/users/:param',
    ]);
    expect(structure(endpoint(model, 'GET /api/users/:param').response)).toEqual({
      id: 'string',
      name: 'string',
    });
  });

  it('maps handlers of pages/api', () => {
    const model = extract({
      'pages/api/users/[id].ts': `export default function handler(req, res) { res.status(200).json({ id: 1 }); }`,
      'pages/api/index.ts': `export default (req, res) => { res.json({ up: true }); };`,
    });
    const found = model.endpoints.find((e) => e.path === '/api/users/:param');
    expect(structure(found?.response)).toEqual({ id: 'number' });
    expect(model.endpoints.some((e) => e.path === '/api')).toBe(true);
  });
});

describe('OpenAPI', () => {
  const config = JSON.stringify({
    components: [{ id: 'api', name: 'API', kind: 'backend', paths: ['src/**'] }],
    api: { openapi: 'openapi.yaml' },
  });
  const yaml = `openapi: 3.0.0
info: { title: t, version: '1' }
paths:
  /users/{id}:
    get:
      responses:
        '200':
          description: ok
          content:
            application/json:
              schema:
                $ref: '#/components/schemas/User'
        '404': { description: missing }
  /documented-only:
    post:
      responses:
        '201':
          description: ok
          content:
            application/json:
              schema: { type: array, items: { type: integer } }
components:
  schemas:
    User:
      type: object
      required: [id, plan]
      properties:
        id: { type: string }
        nick: { type: string, nullable: true }
        plan: { type: string, enum: [free, pro] }
        boss: { $ref: '#/components/schemas/User' }
`;
  const app = (body: string) => `import express from 'express';
const app = express();
app.get('/users/:id', (req, res) => res.json(${body}));`;

  const run = (files: FileMap) =>
    extract({ 'bifrost.config.json': config, 'openapi.yaml': yaml, ...files });

  it('replaces the inferred response with the declared one, located in the document', () => {
    const found = endpoint(
      run({ 'src/app.ts': app(`{ id: 'x', plan: 'free' }`) }),
      'GET /users/:param',
    );
    expect(found.responseSource).toBe('declared');
    expect(structure(found.response)).toEqual({
      id: 'string',
      'nick?': { anyOf: ['string', 'null'] },
      plan: { anyOf: ['=free', '=pro'] },
      'boss?': 'unknown',
    });
    expect(found.response?.properties?.plan?.location).toMatchObject({
      file: 'openapi.yaml',
      line: lineOf(yaml, '        plan: {'),
    });
    expect(found.responseDependsOn).toContain('openapi.yaml');
    expect(found.handlerFile).toBe('src/app.ts');
  });

  it('warns when the code does not send a field that the document promises', () => {
    const model = run({ 'src/app.ts': app(`{ id: 'x' }`) });
    expect(model.diagnostics.some((d) => d.level === 'warning' && /plan/.test(d.message))).toBe(
      true,
    );
  });

  it('reads JSON documents and survives broken ones', () => {
    const json = {
      openapi: '3.0.0',
      paths: {
        '/a': {
          get: {
            responses: {
              200: {
                content: {
                  'application/json': {
                    schema: { type: 'object', properties: { a: { type: 'boolean' } } },
                  },
                },
              },
            },
          },
        },
      },
    };
    const jsonConfig = config.replace('openapi.yaml', 'openapi.json');
    const source = `import express from 'express';\nconst app = express();\napp.get('/a', (req, res) => res.json(load()));\ndeclare function load(): any;`;
    const good = extract({
      'bifrost.config.json': jsonConfig,
      'openapi.json': JSON.stringify(json),
      'src/app.ts': source,
    });
    expect(structure(endpoint(good, 'GET /a').response)).toEqual({ 'a?': 'boolean' });
    for (const broken of [
      '{',
      '[]',
      'null',
      '"x"',
      '{"paths":{"/a":null}}',
      '{"paths":{"/a":{"get":{"responses":{"200":{"$ref":"#/x"}}}}}}',
    ]) {
      const bad = extract({
        'bifrost.config.json': jsonConfig,
        'openapi.json': broken,
        'src/app.ts': source,
      });
      expect(endpoint(bad, 'GET /a').response).toEqual({ kind: 'unknown' });
    }
  });

  it('says so when the configured document is missing', () => {
    const model = extract({ 'bifrost.config.json': config, 'src/app.ts': app(`{ id: 'x' }`) });
    expect(model.diagnostics.some((d) => d.message.includes('openapi.yaml'))).toBe(true);
    expect(structure(endpoint(model, 'GET /users/:param').response)).toEqual({ id: 'string' });
  });
});
