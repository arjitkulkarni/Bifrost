import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ASSET_CACHE, contentPolicy, pageHeaders, webAppFolder, withWebApp } from '../src/web';
import { testApp } from './helpers';

const root = resolve(import.meta.dirname, '../../..');
const PAGE = `<!doctype html><html><head><script>start()</script></head><body>
<script type="module" src="/assets/app-1a2b.js"></script></body></html>`;

describe('the web app and the API in one process', () => {
  let folder: string;
  let host: ReturnType<typeof withWebApp>;

  beforeAll(() => {
    folder = mkdtempSync(join(tmpdir(), 'bifrost-web-'));
    mkdirSync(join(folder, 'assets'));
    writeFileSync(join(folder, 'index.html'), PAGE);
    writeFileSync(join(folder, 'assets/app-1a2b.js'), 'console.log(1)');
    writeFileSync(join(folder, 'favicon.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
    host = withWebApp(testApp(), folder);
  });
  afterAll(() => rmSync(folder, { recursive: true, force: true }));

  it('answers every address of the web app with the page', async () => {
    for (const path of ['/', '/pull-requests/65f0', '/projects?tab=graph', '/apiary']) {
      const answer = await request(host).get(path).expect(200);
      expect(answer.text).toBe(PAGE);
      expect(answer.type).toBe('text/html');
      expect(answer.headers['cache-control']).toBe('no-cache');
      expect(answer.headers['content-security-policy']).toBe(contentPolicy(PAGE));
      expect(answer.headers['x-powered-by']).toBeUndefined();
    }
  });

  it('lets browsers keep built files, and does not hand out the page for a missing one', async () => {
    const built = await request(host).get('/assets/app-1a2b.js').expect(200);
    expect(built.type).toMatch(/javascript/);
    expect(built.headers['cache-control']).toBe(ASSET_CACHE);
    const gone = await request(host).get('/assets/app-9z9z.js').expect(404);
    expect(gone.type).toBe('text/plain');
    expect(gone.headers['cache-control']).toBeUndefined();
    const icon = await request(host).get('/favicon.svg').expect(200);
    expect(icon.type).toBe('image/svg+xml');
  });

  it('leaves everything below /api to the API', async () => {
    const health = await request(host).get('/api/health').expect(200);
    expect(health.body.status).toBe('ok');
    // The policy of the API itself, which allows even less than the one of the page.
    expect(health.headers['content-security-policy']).toMatch(/^default-src 'none';/);
    expect(health.headers['content-security-policy']).not.toContain('sha256-');
    const unknown = await request(host).get('/api/v1/nothing').expect(404);
    expect(unknown.type).toBe('application/json');
    await request(host).get('/api').expect(404).expect('content-type', /json/);
    await request(host).post('/pull-requests/65f0').expect(404);
  });

  it('cannot be talked into handing out files outside of its folder', async () => {
    for (const path of ['/assets/..%2f..%2fsecret.txt', '/..%2fsecret.txt', '/%2e%2e/secret.txt']) {
      const answer = await request(host).get(path);
      expect(answer.status === 200 ? answer.text : PAGE).toBe(PAGE);
    }
  });

  it('only accepts a configured folder that holds a web app', () => {
    expect(webAppFolder(folder)).toBe(resolve(folder));
    expect(() => webAppFolder(join(folder, 'assets'))).toThrow(/WEB_DIST/);
    // Running from source, as in development: Vite serves the app.
    expect(webAppFolder(undefined)).toBeNull();
  });
});

describe('vercel.json', () => {
  interface Entry {
    source: string;
    destination?: string;
    headers: { key: string; value: string }[];
  }
  const config = JSON.parse(readFileSync(join(root, 'vercel.json'), 'utf8')) as {
    rewrites: Entry[];
    headers: Entry[];
  };
  const matches = (source: string, path: string) => new RegExp(`^${source}$`).test(path);
  const headersOf = (path: string) =>
    Object.fromEntries(
      config.headers
        .filter((h) => matches(h.source, path))
        .flatMap((h) => h.headers.map(({ key, value }) => [key, value])),
    );
  const targetOf = (path: string) =>
    config.rewrites.find((r) => matches(r.source, path))?.destination;

  it('sends the same headers as this server', () => {
    // The hash of the inline script in the page changes with the script.
    const page = readFileSync(join(root, 'apps/web/index.html'), 'utf8').replace(/\r\n/g, '\n');
    expect(headersOf('/projects')).toEqual(pageHeaders(page));
    expect(headersOf('/assets/app-1a2b.js')).toEqual({
      ...pageHeaders(page),
      'Cache-Control': ASSET_CACHE,
    });
    // The API sets its own, stricter ones.
    expect(headersOf('/api/v1/meta')).toEqual({});
  });

  it('sends the same addresses to the API and to the page', () => {
    expect(targetOf('/api/v1/pull-requests/1')).toBe('/api');
    expect(targetOf('/')).toBe('/index.html');
    expect(targetOf('/pull-requests/65f0')).toBe('/index.html');
    expect(targetOf('/apiary')).toBe('/index.html');
    expect(targetOf('/assets/gone.js')).toBeUndefined();
  });
});
