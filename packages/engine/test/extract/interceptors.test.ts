import { describe, expect, it } from 'vitest';
import { consumer, extract, readPaths } from './helpers';

/**
 * A response interceptor decides what every request of an axios instance resolves to. Overlooking
 * one makes the reads of all callers wrong at once.
 */

const load = (interceptors: string, more = '') =>
  extract({
    'src/http.ts': `import axios from 'axios';
import { convert } from 'some-package';
export const http = axios.create({ baseURL: '/api'${more} });
${interceptors}`,
    'src/use.ts': `import { http } from './http';
export async function show() { const result = await http.get('/x'); return result.name; }
export async function list() { const { data } = await http.get('/y'); return data.name; }`,
  });

const use = (success: string) => `http.interceptors.response.use(${success});`;

describe('axios response interceptors', () => {
  it.each([
    ['none', ''],
    ['one for errors only', use('undefined, (e) => Promise.reject(e)')],
    ['one that logs', use('(res) => { console.log(res.status); return res; }')],
    ['one that measures', use('(res) => { res.config.took = 1; return res; }')],
    [
      'one for requests',
      'http.interceptors.request.use((config) => { config.data = 1; return config; });',
    ],
    ['one of the default instance', 'axios.interceptors.response.use((res) => res.data);'],
  ])('keeps the envelope with %s', (_name, code) => {
    const model = load(code);
    expect(readPaths(consumer(model, 'GET /api/x'))).toEqual([]);
    expect(readPaths(consumer(model, 'GET /api/y'))).toEqual(['name']);
  });

  it.each([
    ['an arrow function', use('(res) => res.data')],
    ['a destructured parameter', use('({ data }) => data')],
    [
      'an early return without a body',
      use('(res) => { if (res.status === 204) return res; return res.data; }'),
    ],
  ])('hands out the body with %s', (_name, code) => {
    const model = load(code);
    expect(readPaths(consumer(model, 'GET /api/x'))).toEqual(['name']);
    expect(readPaths(consumer(model, 'GET /api/y'))).toEqual(['data', 'data.name']);
  });

  it.each([
    ['one interceptor', use('({ data: body }) => body.result')],
    ['two interceptors in a row', use('(res) => res.data') + use('(body) => body.result')],
  ])('steps into an envelope of the API with %s', (_name, code) => {
    expect(readPaths(consumer(load(code), 'GET /api/x'))).toEqual(['result', 'result.name']);
  });

  it.each([
    ['a converted body', use('(res) => ({ ...res, data: convert(res.data) })')],
    ['a body replaced in place', use('(res) => { res.data = convert(res.data); return res; }')],
    ['a conversion in a second step', use('(res) => res.data') + use('(body) => convert(body)')],
    ['an interceptor from a package', use('convert')],
    [
      'results that depend on the response',
      use('(res) => (res.data.ok ? res.data.result : res.data)'),
    ],
  ])('claims no field for %s', (_name, code) => {
    const call = consumer(load(code), 'GET /api/y');
    expect(call.reads).toEqual([]);
    expect(call.untraced).toEqual([[]]);
  });

  it('claims no field when the instance transforms the text itself', () => {
    const call = consumer(load('', ', transformResponse: [(text) => convert(text)]'), 'GET /api/y');
    expect(call).toMatchObject({ reads: [], untraced: [[]] });
  });

  it('does not take the repetition of a request for a request of its own', () => {
    const model = load(`http.interceptors.response.use((res) => res, async (error) => {
  const original = error.config;
  if (error.response.status === 401) { await http.post('/refresh'); return http(original); }
  throw error;
});`);
    expect(model.consumers.map((c) => `${c.method} ${c.path}`).sort()).toEqual([
      'GET /api/x',
      'GET /api/y',
      'POST /api/refresh',
    ]);
  });

  it('reports a request to a link that is not known, instead of inventing a path', () => {
    const model = extract({
      'src/a.ts': `import axios from 'axios';
import { currentPage } from 'some-package';
const http = axios.create({ baseURL: '/api' });
const next = (link) => http.get(link);
export const more = () => next(currentPage().links.next);`,
    });
    expect(model.consumers).toEqual([]);
    expect(model.diagnostics.map((d) => d.code)).toContain('dynamic_url');
  });
});
