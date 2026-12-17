import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { consumer, extract, structure } from './helpers';

/** Which HTTP calls are found, with which method and path. */

const calls = (files: FileMap | string): string[] => {
  const model = extract(typeof files === 'string' ? { 'src/a.ts': files } : files);
  return model.consumers
    .map((c) => `${c.method} ${c.path}${c.hadBaseUrlPrefix ? ' (base)' : ''}`)
    .sort();
};

describe('fetch', () => {
  it('reads method, path and parameters', () => {
    expect(
      calls(`
fetch('/api/users');
fetch('/api/users', { method: 'POST', body: '{}' });
fetch(\`/api/users/\${id}\`, { method: 'delete' });
window.fetch('/api/window');
fetch('/api/users/' + id + '/posts');
fetch('/api/users?limit=10#top');
fetch(\`/api/search?q=\${q}\`);
fetch(new URL('/api/url', location.origin));
fetch(new Request('/api/request', { method: 'PUT' }));
`),
    ).toEqual([
      'DELETE /api/users/:param',
      'GET /api/search',
      'GET /api/url (base)',
      'GET /api/users',
      'GET /api/users',
      'GET /api/users/:param/posts',
      'GET /api/window',
      'POST /api/users',
      'PUT /api/request',
    ]);
  });

  it('strips configured base addresses and marks the match as less certain', () => {
    expect(
      calls(`
const API_URL = process.env.API_URL;
fetch(\`\${API_URL}/users\`);
fetch(\`\${import.meta.env.VITE_API_URL}/teams/\${id}\`);
fetch(process.env.NEXT_PUBLIC_API + '/things');
fetch((process.env.API_URL ?? 'http://localhost:3000') + '/fallback');
fetch('http://localhost:4000/api/local');
`),
    ).toEqual([
      'GET /api/local',
      'GET /fallback (base)',
      'GET /teams/:param (base)',
      'GET /things (base)',
      'GET /users (base)',
    ]);
  });

  it('keeps constant prefixes as part of the path', () => {
    expect(
      calls({
        'src/config.ts': `export const API_BASE = '/api/v1';`,
        'src/a.ts': `import { API_BASE } from './config';\nfetch(\`\${API_BASE}/users\`);`,
      }),
    ).toEqual(['GET /api/v1/users']);
  });

  it('uses URL helpers and route tables', () => {
    expect(
      calls({
        'src/routes.ts': `export const routes = { user: (id: string) => \`/api/users/\${id}\`, list: '/api/users' };
export function apiUrl(path: string) { return \`\${import.meta.env.VITE_API}\${path}\`; }`,
        'src/a.ts': `import { routes, apiUrl } from './routes';
fetch(routes.user('1'));
fetch(routes.list);
fetch(apiUrl('/api/things'));`,
      }),
    ).toEqual(['GET /api/things (base)', 'GET /api/users', 'GET /api/users/1']);
  });

  it('finds every path of a table or a switch that decides at run time', () => {
    const names = ['users', 'orders', 'teams', 'plans', 'seats', 'bills', 'logs', 'keys', 'tags'];
    const expected = names.map((n) => `GET /api/${n}`).sort();
    const table = names.map((n) => `${n}: '/api/${n}'`).join(', ');
    const cases = names.map((n) => `case '${n}': url = '/api/${n}'; break;`).join(' ');
    expect(
      calls(`const PATHS = { ${table} };
export const load = (kind: keyof typeof PATHS) => fetch(PATHS[kind]);`),
    ).toEqual(expected);
    expect(
      calls(`export function load(kind: string) {
  let url = '/api/users';
  switch (kind) { ${cases} }
  return fetch(url);
}`),
    ).toEqual(expected);
  });

  it('says so when some of the possible addresses are not known', () => {
    const model = extract({
      'src/a.ts': "declare const custom: string;\nfetch(flag ? '/api/users' : custom);",
    });
    expect(model.consumers.map((c) => c.path)).toEqual(['/api/users']);
    expect(model.diagnostics.map((d) => d.code)).toContain('dynamic_url');
  });

  it('reports a computed address instead of guessing', () => {
    const model = extract({
      'src/a.ts': `export const load = () => fetch(getUrl());\ndeclare function getUrl(): string;`,
    });
    expect(model.consumers).toEqual([]);
    expect(model.diagnostics.filter((d) => d.code === 'dynamic_url')).toMatchObject([
      { location: { file: 'src/a.ts', line: 1 } },
    ]);
  });

  it('leaves third-party hosts out of the contract, visibly', () => {
    const model = extract({ 'src/a.ts': `fetch('https://api.stripe.com/v1/charges');` });
    expect(model.consumers).toEqual([]);
    expect(model.diagnostics.some((d) => d.code === 'dynamic_url' && d.level === 'info')).toBe(
      true,
    );
  });

  it('is not confused by an unrelated local function called fetch', () => {
    expect(calls(`function fetch(path: string) { return path; }\nfetch('/api/users');`)).toEqual(
      [],
    );
  });
});

describe('axios', () => {
  it('supports the call forms and instances', () => {
    expect(
      calls(`import axios from 'axios';
const api = axios.create({ baseURL: '/api' });
const remote = axios.create({ baseURL: process.env.API_URL });
axios.get('/a');
axios.post('/b', { x: 1 });
axios('/c');
axios({ url: '/d', method: 'patch' });
axios.request({ url: '/e', method: 'PUT' });
api.get(\`/users/\${id}\`);
api.delete('users');
remote.get('/teams');
`),
    ).toEqual([
      'DELETE /api/users',
      'GET /a',
      'GET /api/users/:param',
      'GET /c',
      'GET /teams (base)',
      'PATCH /d',
      'POST /b',
      'PUT /e',
    ]);
  });

  it('follows an instance exported from another file', () => {
    expect(
      calls({
        'src/http.ts': `import axios from 'axios';\nconst http = axios.create({ baseURL: '/api' });\nhttp.interceptors.request.use((c) => c);\nexport default http;`,
        'src/users.ts': `import http from './http';\nexport const load = () => http.get('/users');`,
      }),
    ).toEqual(['GET /api/users']);
  });
});

describe('clients and wrappers', () => {
  it('reports the call through a local wrapper, not the wrapper itself', () => {
    const model = extract({
      'src/http.ts': `export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch('/api' + path, init);
  return res.json();
}
export const get = <T>(path: string) => request<T>(path);
export const post = <T>(path: string, body: unknown) => request<T>(path, { method: 'POST', body: JSON.stringify(body) });`,
      'src/users.ts': `import { get, post } from './http';
interface User { id: string; name: string }
export const loadUser = (id: string) => get<User>(\`/users/\${id}\`);
export const saveUser = (u: User) => post<User>('/users', u);`,
    });
    expect(
      model.consumers.map(
        (c) => `${c.method} ${c.path} ${c.file}:${c.location.line} ${c.expectedTypeName}`,
      ),
    ).toEqual(['GET /api/users/:param src/users.ts:3 User', 'POST /api/users src/users.ts:4 User']);
    expect(structure(consumer(model, 'GET /api/users/:param').expected)).toEqual({
      id: 'string',
      name: 'string',
    });
  });

  it('understands class based clients', () => {
    expect(
      calls({
        'src/client.ts': `export class ApiClient {
  constructor(private baseUrl: string) {}
  private async request(method: string, path: string) {
    const res = await fetch(\`\${this.baseUrl}\${path}\`, { method });
    return res.json();
  }
  get(path: string) { return this.request('GET', path); }
  remove(path: string) { return this.request('DELETE', path); }
}`,
        'src/use.ts': `import { ApiClient } from './client';
const client = new ApiClient('/api');
client.get('/users');
client.remove('/users/1');`,
      }),
    ).toEqual(['DELETE /api/users/1', 'GET /api/users']);
  });

  it('accepts configured client names whose implementation is not visible', () => {
    const model = extract({
      'bifrost.config.json': JSON.stringify({
        components: [{ id: 'web', name: 'Web', kind: 'frontend', paths: ['src/**'] }],
        api: { clients: ['gateway'] },
      }),
      'src/a.ts': `import { gateway } from '@acme/sdk';
interface User { id: string }
const user = await gateway.get<User>('/users/1');
export {};
console.log(user.id);
other.get('/not/this');`,
    });
    expect(model.consumers).toHaveLength(1);
    expect(model.consumers[0]).toMatchObject({
      method: 'GET',
      path: '/users/1',
      componentKey: 'web',
      expectedTypeName: 'User',
      hadBaseUrlPrefix: true,
    });
  });

  it('does not take caches, Maps, headers or routers for HTTP clients', () => {
    expect(
      calls(`import { createClient } from 'redis';
import express from 'express';
const client = createClient();
client.get('/users');
const http = new Map<string, number>();
http.get('/users');
const app = express();
app.get('/users', (req, res) => { req.headers.get('/x'); res.json({}); });
new URLSearchParams().get('/a');
localStorage.getItem('/b');`),
    ).toEqual([]);
  });

  it.each([
    ["import ky from 'ky';\nky('/api/x').json();", 'GET /api/x'],
    ["import got from 'got';\ngot('/api/x', { method: 'POST' }).json();", 'POST /api/x'],
    [
      "import ky from 'ky';\nconst api = ky.create({ prefixUrl: '/api' });\napi.get('x').json();",
      'GET /api/x',
    ],
    [
      "import got from 'got';\nconst users = got.extend({ prefixUrl: '/api' });\nusers.delete('x');",
      'DELETE /api/x',
    ],
    ["const user = await $fetch('/api/x');\nexport {};", 'GET /api/x'],
    ["export const load = async ({ fetch }) => (await fetch('/api/x')).json();", 'GET /api/x'],
    ["const { data } = await useFetch('/api/x');\nexport {};", 'GET /api/x (base)'],
  ])('finds the request in %j', (source, expected) => {
    expect(calls(source).map((c) => c.replace(' (base)', ''))).toEqual([
      expected.replace(' (base)', ''),
    ]);
  });

  it.each([
    ['@reduxjs/toolkit/query/react', 'RTK Query'],
    ['@apollo/client', 'GraphQL'],
    ['@trpc/client', 'tRPC'],
    ['jquery', 'jquery'],
  ])('says that requests of %s are not analysed', (specifier, name) => {
    const { diagnostics } = extract({ 'src/a.ts': `import * as lib from '${specifier}';` });
    const found = diagnostics.filter((d) => d.code === 'unknown_consumer_type');
    expect(found.map((d) => d.message).join()).toContain(name);
    expect(found[0]?.location).toMatchObject({ file: 'src/a.ts', line: 1 });
  });

  it('finds SWR keys through their fetcher', () => {
    expect(
      calls({
        'src/User.tsx': `import useSWR from 'swr';
const fetcher = (url: string) => fetch(url).then((r) => r.json());
export function User({ id }) {
  const { data } = useSWR(\`/api/users/\${id}\`, fetcher);
  return <p>{data?.name}</p>;
}`,
      }),
    ).toEqual(['GET /api/users/:param']);
  });

  it('follows wrappers that pass all their arguments on', () => {
    const model = extract({
      'src/User.tsx': `import useSWR from 'swr';
const fetcher = (...args: Parameters<typeof fetch>) => fetch(...args).then((res) => res.json());
export function User({ id }) {
  const { data } = useSWR(\`/api/users/\${id}\`, fetcher);
  return <p>{data?.name}</p>;
}`,
    });
    const call = consumer(model, 'GET /api/users/:param');
    expect(call.location.line).toBe(4);
    expect(call.reads.map((r) => [r.path.join('.'), r.location.line])).toEqual([['name', 5]]);

    expect(
      calls(`
const inner = (...all) => fetch(...all);
const outer = (path: string, ...rest) => inner('/api' + path, ...rest);
outer('/one');
outer('/two', { method: 'DELETE' });
`),
    ).toEqual(['DELETE /api/two', 'GET /api/one']);
  });

  it('follows an injectable fetch to its default, and reports nothing for the default itself', () => {
    const source = `export function createGateway(options: { fetch?: typeof fetch } = {}) {
  const send = options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  return { save: (id: string) => send(\`/api/users/\${id}\`, { method: 'PUT' }) };
}`;
    const model = extract({ 'src/gateway.ts': source });
    expect(model.consumers.map((c) => [c.method, c.path, c.location.line])).toEqual([
      ['PUT', '/api/users/:param', 3],
    ]);
    expect(model.diagnostics.filter((d) => d.code === 'dynamic_url')).toEqual([]);
  });

  it('still reports a spread whose contents are unknown', () => {
    const model = extract({ 'src/a.ts': 'const list = compute();\nfetch(...list);' });
    expect(model.consumers).toEqual([]);
    expect(
      model.diagnostics.filter((d) => d.code === 'dynamic_url').map((d) => d.location?.line),
    ).toEqual([2]);
  });

  it('ignores calls in tests, mocks and stories', () => {
    expect(
      calls({
        'src/a.test.ts': `fetch('/api/users');`,
        'tests/b.ts': `fetch('/api/users');`,
        'src/__mocks__/c.ts': `fetch('/api/users');`,
        'src/d.stories.tsx': `fetch('/api/users');`,
      }),
    ).toEqual([]);
  });
});
