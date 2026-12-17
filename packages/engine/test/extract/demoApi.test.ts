import { describe, expect, it } from 'vitest';
import { shapeToString } from '@bifrost/shared';
import { endpoint, extract, lineOf, loadExample, readsOf, structure, consumer } from './helpers';

/**
 * The product's reference scenario, run on the real example sources: the API renames `name` to
 * `fullName` in UserResponse while the web app still reads `user.name`.
 */

const SERVICE = 'src/services/userService.ts';
const files = loadExample('demo-api');
const model = extract(files, undefined, 'acme/customer-api');

describe('demo-api', () => {
  it('finds every mounted endpoint and nothing else', () => {
    expect(
      model.endpoints.map((e) => `${e.method} ${e.path} (${e.rawPath}) ${e.handlerFile}`),
    ).toEqual([
      'GET /api/health (/api/health) src/app.ts',
      'GET /api/users (/) src/routes/users.ts',
      'GET /api/users/:param (/:id) src/routes/users.ts',
    ]);
  });

  it('knows the success response of GET /api/users/:id with exact locations', () => {
    const found = endpoint(model, 'GET /api/users/:param');
    expect(found.response?.typeName).toBe('UserResponse');
    expect(structure(found.response)).toEqual({
      id: 'string',
      name: 'string',
      email: 'string',
      plan: { anyOf: ['=free', '=pro'] },
    });
    const declaration = lineOf(files[SERVICE]!, 'export interface UserResponse');
    expect(found.response?.properties?.name?.location).toEqual({
      repoKey: 'acme/customer-api',
      file: SERVICE,
      line: declaration + 2,
      column: 3,
    });
    expect(found.responseSource).toBe('inferred');
    expect(found.responseLocation).toMatchObject({
      file: 'src/routes/users.ts',
      line: lineOf(files['src/routes/users.ts']!, 'res.json(toUserResponse(user))'),
    });
    expect(found.responseDependsOn).toEqual(['src/routes/users.ts', SERVICE]);
  });

  it('keeps error bodies out of the response', () => {
    expect(shapeToString(endpoint(model, 'GET /api/users/:param').response!)).not.toContain(
      'error',
    );
  });

  it('describes the list endpoint element by element', () => {
    const list = structure(endpoint(model, 'GET /api/users').response) as { items: unknown[] };
    expect(list.items[0]).toEqual(structure(endpoint(model, 'GET /api/users/:param').response));
  });

  it('reads environment variables, the model, its accesses and the migration', () => {
    expect(model.envRefs.map((r) => r.key).sort()).toEqual(['MONGODB_URI', 'PORT']);
    expect(model.dbModels).toHaveLength(1);
    expect(model.dbModels[0]).toMatchObject({
      name: 'User',
      collection: 'users',
      file: 'src/models/User.ts',
    });
    expect({ ...model.dbModels[0]!.fields }).toEqual({
      name: { type: 'String', required: true },
      email: { type: 'String', required: true },
      plan: { type: 'String', required: false },
      createdAt: { type: 'Date', required: false },
      updatedAt: { type: 'Date', required: false },
    });
    // The model is loaded with a dynamic import inside the service.
    expect(model.dbAccesses.map((a) => `${a.mode} ${a.collection} ${a.file}`)).toEqual([
      `read users ${SERVICE}`,
      `read users ${SERVICE}`,
    ]);
    expect(model.migrations).toHaveLength(1);
    expect(model.migrations[0]).toMatchObject({
      hasDown: true,
      operations: [{ kind: 'createIndex', collection: 'users', destructive: false }],
    });
  });

  it('has nothing to complain about apart from a missing config', () => {
    expect(model.diagnostics.filter((d) => d.code !== 'config_missing')).toEqual([]);
  });
});

describe('the reference change', () => {
  const rename = (text: string): string =>
    text
      .replace('  id: string;\n  name: string;', '  id: string;\n  fullName: string;')
      .replace('name: doc.name,', 'fullName: doc.name,')
      .replace('a.name.localeCompare(b.name)', 'a.fullName.localeCompare(b.fullName)');

  it('shows `name` replaced by `fullName` at the declaration line', () => {
    const changed = { ...files, [SERVICE]: rename(files[SERVICE]!) };
    expect(changed[SERVICE]).not.toBe(files[SERVICE]);
    const after = endpoint(extract(changed), 'GET /api/users/:param');
    expect(Object.keys(after.response!.properties!)).toEqual(
      expect.arrayContaining(['id', 'fullName', 'email', 'plan']),
    );
    expect(after.response!.properties!.name).toBeUndefined();
    expect(after.response!.properties!.fullName!.location?.line).toBe(
      lineOf(changed[SERVICE]!, '  fullName: string;'),
    );
    const list = structure(endpoint(extract(changed), 'GET /api/users').response) as {
      items: object[];
    };
    expect(list.items[0]).toHaveProperty('fullName');
    expect(list.items[0]).not.toHaveProperty('name');
  });

  it('shows an additive change as both fields', () => {
    const changed = {
      ...files,
      [SERVICE]: files[SERVICE]!.replace(
        '  id: string;\n  name: string;',
        '  id: string;\n  name: string;\n  fullName?: string;',
      ),
    };
    expect(structure(endpoint(extract(changed), 'GET /api/users/:param').response)).toMatchObject({
      name: 'string',
      'fullName?': 'string',
    });
  });

  it('finds the read of `user.name` in a consumer written like the customer web app', () => {
    const api = `import type { User } from './types';
const API_URL = import.meta.env.VITE_API_URL ?? 'http://localhost:4000';
export async function getUser(id: string): Promise<User> {
  const res = await fetch(\`\${API_URL}/api/users/\${id}\`);
  if (!res.ok) throw new Error('Request failed');
  return (await res.json()) as User;
}
`;
    const page = `import { useQuery } from '@tanstack/react-query';
import { getUser } from '../lib/api';
export function UserPage({ id }: { id: string }) {
  const { data: user } = useQuery({ queryKey: ['user', id], queryFn: () => getUser(id) });
  if (!user) return null;
  return <h1>{user.name}</h1>;
}
`;
    const web = extract({
      'src/lib/api.ts': api,
      'src/lib/types.ts': 'export interface User { id: string; name: string; email: string }',
      'src/pages/UserPage.tsx': page,
    });
    const call = consumer(web, 'GET /api/users/:param');
    expect(call).toMatchObject({
      file: 'src/lib/api.ts',
      hadBaseUrlPrefix: true,
      expectedTypeName: 'User',
    });
    expect(readsOf(call)).toEqual(['name @ src/pages/UserPage.tsx:6']);
  });
});
