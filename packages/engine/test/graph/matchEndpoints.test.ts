import { describe, expect, it } from 'vitest';
import { endpointKey, matchConsumer, type ConsumerMatch } from '../../src/graph/matchEndpoints';
import type { EndpointInfo } from '../../src/types';
import { API, call, endpoint, shuffled, WEB } from './builders';

const routes = (...list: string[]) => list.map((r, i) => endpoint(r, `src/routes.ts:${i + 1}`));

const describeMatch = (match: ConsumerMatch): string | null => {
  if (!match) return null;
  if ('ambiguous' in match) return `ambiguous: ${match.ambiguous.map(endpointKey).join(', ')}`;
  return `${match.confidence}: ${endpointKey(match.endpoint)}`;
};

const match = (
  request: string,
  endpoints: EndpointInfo[],
  parts: Parameters<typeof call>[2] = {},
) => describeMatch(matchConsumer(call(request, 'src/api.ts:1', parts), endpoints));

describe('matchConsumer', () => {
  it('matches the same path and method', () => {
    expect(match('GET /api/users/:param', routes('GET /api/users/:param'))).toBe(
      `static: ${API} GET /api/users/:param`,
    );
    expect(match('GET /api/users', routes('GET /api/orders'))).toBeNull();
    expect(match('GET /api/users/:param/orders', routes('GET /api/users/:param'))).toBeNull();
  });

  it('prefers the literal route for a literal URL and the parameter for a computed one', () => {
    const endpoints = routes('GET /users/:param', 'GET /users/me');
    expect(match('GET /users/me', endpoints)).toBe(`static: ${API} GET /users/me`);
    expect(match('GET /users/:param', endpoints)).toBe(`static: ${API} GET /users/:param`);
    expect(match('GET /users/42', endpoints)).toBe(`static: ${API} GET /users/:param`);
  });

  it('does not claim that a computed segment equals a fixed word', () => {
    expect(match('GET /users/:param', routes('GET /users/me'))).toBe(
      `ambiguous: ${API} GET /users/me`,
    );
    expect(match('GET /:param', routes('GET /users', 'GET /orders'))).toBeNull();
  });

  it('never matches another method, and knows ALL and HEAD', () => {
    expect(match('DELETE /users/:param', routes('GET /users/:param'))).toBeNull();
    expect(match('DELETE /users/:param', routes('ALL /users/:param'))).toBe(
      `static: ${API} ALL /users/:param`,
    );
    expect(match('GET /users', routes('ALL /users', 'GET /users'))).toBe(
      `static: ${API} GET /users`,
    );
    expect(match('HEAD /users', routes('GET /users'))).toBe(`static: ${API} GET /users`);
    expect(match('GET /users', routes('HEAD /users'))).toBeNull();
  });

  it('reports routes that are equally specific as ambiguous, whatever their order', () => {
    const endpoints = routes('GET /x/:param', 'GET /:param/y');
    const expected = `ambiguous: ${API} GET /:param/y, ${API} GET /x/:param`;
    expect(match('GET /x/y', endpoints)).toBe(expected);
    expect(match('GET /x/y', [...endpoints].reverse())).toBe(expected);
  });

  it('matches by suffix only when a base URL was stripped', () => {
    const endpoints = routes('GET /api/users/:param');
    expect(match('GET /users/:param', endpoints, { hadBaseUrlPrefix: true })).toBe(
      `inferred: ${API} GET /api/users/:param`,
    );
    expect(match('GET /users/:param', endpoints)).toBeNull();
    expect(match('GET /:param', endpoints, { hadBaseUrlPrefix: true })).toBeNull();
    expect(match('GET /', endpoints, { hadBaseUrlPrefix: true })).toBeNull();
  });

  it('never calls a match behind an unknown base URL static', () => {
    expect(match('GET /api/users', routes('GET /api/users'), { hadBaseUrlPrefix: true })).toBe(
      `inferred: ${API} GET /api/users`,
    );
  });

  it('reports several possible base paths as ambiguous, but not ones that contain a parameter', () => {
    const base = { hadBaseUrlPrefix: true };
    expect(match('GET /users', routes('GET /v1/users', 'GET /v2/users'), base)).toBe(
      `ambiguous: ${API} GET /v1/users, ${API} GET /v2/users`,
    );
    expect(
      match(
        'GET /users/:param',
        routes('GET /api/users/:param', 'GET /api/orgs/:param/users/:param'),
        base,
      ),
    ).toBe(`inferred: ${API} GET /api/users/:param`);
  });

  it('reports the same route in two services as ambiguous unless the caller serves one itself', () => {
    const other = endpoint('GET /health', 'src/b.ts:1', { repoKey: 'acme/billing' });
    const own = endpoint('GET /health', 'src/c.ts:1', { repoKey: WEB });
    const api = endpoint('GET /health', 'src/a.ts:1');
    expect(match('GET /health', [api, other])).toBe(
      `ambiguous: acme/billing GET /health, ${API} GET /health`,
    );
    expect(match('GET /health', [api, other, own])).toBe(`inferred: ${WEB} GET /health`);
  });

  it('treats the same route registered twice as one endpoint', () => {
    const twice = [endpoint('GET /users', 'src/b.ts:1'), endpoint('GET /users', 'src/a.ts:9')];
    const result = matchConsumer(call('GET /users', 'src/x.ts:1'), twice);
    expect(result).toMatchObject({ endpoint: { handlerFile: 'src/a.ts' }, confidence: 'static' });
  });

  it('does not confirm a literal remote host, but accepts localhost', () => {
    const endpoints = routes('GET /users/:param');
    const remote = { rawUrl: '"https://api.github.com/users/octocat"', hadBaseUrlPrefix: true };
    expect(match('GET /users/octocat', endpoints, remote)).toBe(
      `ambiguous: ${API} GET /users/:param`,
    );
    const local = { rawUrl: '`http://localhost:4000/users/${id}`', hadBaseUrlPrefix: true };
    expect(match('GET /users/:param', endpoints, local)).toBe(`inferred: ${API} GET /users/:param`);
  });

  it('ignores catch-all routes and prefers concrete routes over wildcards', () => {
    expect(match('GET /anything', routes('GET *', 'GET /*', 'ALL /api/*'))).toBeNull();
    expect(match('GET /api/x', routes('ALL /api/*'))).toBeNull();
    expect(match('GET /files/a/b', routes('GET /files/*'))).toBe(`inferred: ${API} GET /files/*`);
    expect(match('GET /files/a', routes('GET /files/*', 'GET /files/:param'))).toBe(
      `static: ${API} GET /files/:param`,
    );
  });

  it('gives the same answer for every endpoint order', () => {
    const endpoints = routes(
      'GET /a/:param',
      'GET /a/b',
      'ALL /a/b',
      'GET /:param/b',
      'GET /a/*',
      'POST /a/b',
    );
    for (let seed = 1; seed <= 20; seed += 1) {
      expect(match('GET /a/b', shuffled(endpoints, seed))).toBe(`static: ${API} GET /a/b`);
    }
  });

  it('survives hostile paths', () => {
    const endpoints = routes('GET /__proto__/constructor', 'GET /users');
    expect(match('GET /__proto__/constructor', endpoints)).toBe(
      `static: ${API} GET /__proto__/constructor`,
    );
    expect(match(`GET /${'a/'.repeat(20_000)}`, endpoints)).toBeNull();
    expect(match('GET /${'.padEnd(50_000, '{'), endpoints)).toBeNull();
  });
});
