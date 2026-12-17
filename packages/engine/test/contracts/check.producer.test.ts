import { nodeId, shapeToString, type Shape } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import type { Diagnostic, RepoModel } from '../../src/types';
import {
  API,
  apiRepo,
  arr,
  at,
  call,
  CARD,
  change,
  CLIENT,
  diagnostic,
  endpoint,
  lit,
  mod,
  nil,
  num,
  obj,
  readsName,
  repo,
  ROUTES,
  SERVICE,
  shuffledModels,
  str,
  testFile,
  union,
  unknown,
  USER_ROUTE,
  userShape,
  WEB,
  webRepo,
} from '../graph/builders';
import { check, only, outcome } from './scenario';

const user = { file: SERVICE, line: 10 };
const renamed = obj({ id: str, fullName: str, email: str }, user);
const users = (response: Shape | undefined, web: RepoModel = webRepo([readsName()])) => [
  apiRepo(response),
  web,
];
const reading = (...reads: string[]) => webRepo([call(USER_ROUTE, `${CLIENT}:7`, { reads })]);
const declaring = (expected: Shape, ...reads: string[]) =>
  webRepo([call(USER_ROUTE, `${CLIENT}:7`, { expected, reads })]);

describe('a producer renames a field that another repository reads', () => {
  const draft = () => only(check(users(userShape()), users(renamed)));

  it('fails with critical severity and the documented key', () => {
    expect(outcome(draft())).toBe('failed/critical/required');
    expect(draft().key).toBe(`contract:${USER_ROUTE}:${WEB}/${CLIENT}`);
    expect(draft()).toMatchObject({ category: 'api_contract', executor: 'static' });
  });

  it('cites the producer, the reading location, both shapes and the likely rename', () => {
    const d = draft();
    expect(d.source).toEqual({
      repoKey: API,
      file: SERVICE,
      line: 11,
      baseSha: expect.any(String),
      headSha: expect.any(String),
    });
    expect(d.summary).toContain(`${WEB} ${CARD}:9`);
    expect(d.summary).toContain(`${API} ${SERVICE}:11`);
    expect(d.summary).toContain('name → fullName');
    expect(d.reproduce?.description).toContain(`${WEB} ${CARD}:9`);
    expect(d.details).toMatchObject({
      endpointKey: `${API} ${USER_ROUTE}`,
      consumer: { repoKey: WEB, file: CLIENT, line: 7 },
      producer: { repoKey: API, file: SERVICE, line: 11, handlerFile: ROUTES },
      before: shapeToString(userShape()),
      after: shapeToString(renamed),
      possibleRenames: [{ from: 'name', to: 'fullName' }],
      missingReads: [
        {
          field: 'name',
          basis: 'read',
          locations: [{ repoKey: WEB, file: CARD, line: 9 }],
          declaredBefore: { repoKey: API, file: SERVICE, line: 11 },
        },
      ],
      confidence: 'static',
    });
  });

  it('relates to the endpoint, both files and both components', () => {
    expect(draft().relatedNodeIds).toEqual(
      [
        nodeId.component(API, 'api'),
        nodeId.component(WEB, 'web'),
        nodeId.endpoint(API, 'GET', '/api/users/:param'),
        nodeId.module(API, ROUTES),
        nodeId.module(WEB, CARD),
        nodeId.module(WEB, CLIENT),
      ].sort(),
    );
  });

  it('passes when the API keeps the old field next to the new one', () => {
    const d = only(check(users(userShape()), users(userShape({ fullName: str }))));
    expect(outcome(d)).toBe('passed/info/required');
    expect(d.summary).toContain('name');
    expect(d.details).toMatchObject({ addedFields: ['fullName'], missingReads: [] });
  });

  it('also fails behind a stripped base URL, with the confidence recorded', () => {
    const web = webRepo([
      call('GET /users/:param', `${CLIENT}:7`, { reads: ['name'], hadBaseUrlPrefix: true }),
    ]);
    const d = only(check(users(userShape(), web), users(renamed, web)));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.details.confidence).toBe('inferred');
    expect(d.summary).toContain('base URL is not known');
  });
});

describe('reads', () => {
  it('passes when only unread fields disappear', () => {
    const d = only(check(users(userShape()), users(obj({ name: str }, user))));
    expect(outcome(d)).toBe('passed/info/required');
    expect(d.details.removedFields).toEqual(['email', 'id']);
  });

  it('follows nested objects and lists', () => {
    const before = obj({ items: arr(obj({ owner: obj({ name: str }) })) });
    const after = obj({ items: arr(obj({ owner: obj({ title: num }) })) });
    const d = only(
      check(users(before, reading('items.owner.name')), users(after, reading('items.owner.name'))),
    );
    expect(d.status).toBe('failed');
    expect(d.details.missingReads).toMatchObject([{ field: 'items.owner.name' }]);
  });

  it('names the missing parent when a whole object was removed', () => {
    const before = obj({ owner: obj({ name: str }) });
    const d = only(
      check(users(before, reading('owner.name')), users(obj({ id: str }), reading('owner.name'))),
    );
    expect(d.details.missingReads).toMatchObject([{ field: 'owner' }]);
  });

  it('fails when a read field changes its type, but not when a possibility is added', () => {
    const type = (after: Shape) =>
      only(
        check(
          users(userShape(), reading('name')),
          users(userShape({ name: after }), reading('name')),
        ),
      );
    expect(outcome(type(num))).toBe('failed/critical/required');
    expect(type(num).title).toContain('changed the type of name');
    expect(type(num).details.typeChanges).toEqual([
      { field: 'name', from: 'string', to: 'number' },
    ]);
    expect(outcome(type(obj({ first: str })))).toBe('failed/critical/required');
    expect(outcome(type(union(str, nil)))).toBe('warning/medium/optional');
    expect(type(union(str, nil)).summary).toContain('may be null now');
    expect(outcome(type(union(str, num)))).toBe('warning/medium/optional');
    expect(outcome(type(lit('x')))).toBe('passed/info/required');
  });

  it('notices that a list became an object although the element fields are the same', () => {
    const list = users(arr(userShape()), reading('name'));
    expect(outcome(only(check(list, users(userShape(), reading('name')))))).toBe(
      'failed/critical/required',
    );
    const wrapped = only(check(list, users(obj({ items: arr(userShape()) }), reading('name'))));
    expect(wrapped.details.missingReads).toMatchObject([{ field: 'name' }]);
  });

  it('warns when a read field becomes optional, whether declared so or missing from one variant', () => {
    const optional = obj({ id: str, 'name?': str, email: str }, user);
    const variant = union(userShape(), obj({ id: str, email: str }));
    for (const after of [optional, variant]) {
      const d = only(check(users(userShape()), users(after)));
      expect(outcome(d)).toBe('warning/medium/optional');
      expect(d.summary).toContain('not always part of the response');
    }
  });

  it('accepts a field that was optional all along', () => {
    const optional = obj({ id: str, 'name?': str }, user);
    expect(only(check(users(optional), users(obj({ 'name?': str }, user)))).status).toBe('passed');
  });

  it('reads a union as broken only when no variant has the field', () => {
    const before = union(userShape(), obj({ guest: str }));
    expect(only(check(users(before), users(obj({ guest: str })))).status).toBe('failed');
    expect(only(check(users(before), users(union(userShape(), obj({ guest: num }))))).status).toBe(
      'passed',
    );
  });

  it('does not mistake members of JavaScript values for response fields', () => {
    const shape = obj({ items: arr(str), name: str });
    const reads = ['items.length', 'items.map', 'name.trim'];
    expect(
      only(
        check(
          users(shape, reading(...reads)),
          users(obj({ items: arr(str), name: str, x: num }), reading(...reads)),
        ),
      ).status,
    ).toBe('passed');
    const broken = only(
      check(
        users(shape, reading('name.length')),
        users(obj({ items: arr(str) }), reading('name.length')),
      ),
    );
    expect(broken.details.missingReads).toMatchObject([{ field: 'name' }]);
  });

  it('does not block on reads in test files', () => {
    const web = webRepo(
      [call(USER_ROUTE, `${CLIENT}:7`, { reads: ['email', 'name@src/card.test.tsx:3'] })],
      {
        tests: [testFile(WEB, 'src/card.test.tsx', [CARD])],
      },
    );
    expect(only(check(users(userShape(), web), users(renamed, web))).status).toBe('passed');
  });

  it('collects every reading location of every call in the file', () => {
    const web = webRepo([
      call(USER_ROUTE, `${CLIENT}:7`, { reads: [`name@${CARD}:9`, `name@${CARD}:4`] }),
      call(USER_ROUTE, `${CLIENT}:30`, { reads: ['name@src/App.tsx:2'] }),
    ]);
    const d = only(check(users(userShape(), web), users(renamed, web)));
    expect((d.details.missingReads as Array<{ locations: unknown[] }>)[0]?.locations).toEqual([
      at(WEB, 'src/App.tsx:2'),
      at(WEB, `${CARD}:4`),
      at(WEB, `${CARD}:9`),
    ]);
  });
});

describe('declared response types', () => {
  it('fails with high severity when only the declared type requires the removed field', () => {
    const web = declaring(userShape());
    const d = only(check(users(userShape(), web), users(renamed, web)));
    expect(outcome(d)).toBe('failed/high/required');
    expect(d.details.missingReads).toMatchObject([{ field: 'name', basis: 'declared_type' }]);
    expect(
      outcome(
        only(
          check(
            users(userShape(), declaring(obj({ 'name?': str }))),
            users(renamed, declaring(obj({ 'name?': str }))),
          ),
        ),
      ),
    ).toBe('passed/info/required');
  });

  it('stays critical when the field is read as well, and lists it once', () => {
    const web = declaring(userShape(), 'name');
    const d = only(check(users(userShape(), web), users(renamed, web)));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.details.missingReads).toHaveLength(1);
  });

  it('only warns about type drift that nobody reads', () => {
    const web = declaring(userShape(), 'name');
    const d = only(check(users(userShape(), web), users(userShape({ email: num }), web)));
    expect(outcome(d)).toBe('warning/medium/optional');
    expect(d.summary).toContain('email');
  });

  it('accepts a new type that the consumer already declares', () => {
    const tolerant = declaring(obj({ name: union(str, num, nil) }), 'name');
    expect(
      only(check(users(userShape(), tolerant), users(userShape({ name: num }), tolerant))).status,
    ).toBe('passed');
    expect(
      only(
        check(users(userShape(), tolerant), users(userShape({ name: union(str, nil) }), tolerant)),
      ).status,
    ).toBe('passed');
  });

  it('fails when the declared list becomes an object and no read was recorded', () => {
    const web = declaring(arr(obj({})));
    expect(outcome(only(check(users(arr(userShape()), web), users(userShape(), web))))).toBe(
      'failed/high/required',
    );
  });
});

describe('problems that were there before', () => {
  it('reports a field that was already missing as a warning and says so', () => {
    const web = reading('nickname', 'name');
    const d = only(check(users(userShape(), web), users(userShape({ extra: str }), web)));
    expect(outcome(d)).toBe('warning/medium/optional');
    expect(d.summary).toContain('already missing from the response before this pull request');
  });

  it('keeps old drift of the declared type separate from what the change breaks', () => {
    const web = declaring(userShape({ nickname: str }), 'name');
    const harmless = only(check(users(userShape(), web), users(userShape({ extra: str }), web)));
    expect(outcome(harmless)).toBe('warning/low/optional');
    expect(harmless.summary).toContain('already required nickname before');
    const broken = only(check(users(userShape(), web), users(renamed, web)));
    expect(broken.title).toContain('does not return name,');
    expect(broken.title).not.toContain('nickname');
  });
});

describe('what cannot be determined', () => {
  it('is unknown and required when the changed response has no known type', () => {
    const d = only(check(users(userShape()), users(undefined)));
    expect(outcome(d)).toBe('unknown/high/required');
    expect(d.details.after).toBe('unknown');
  });

  it('is optional when the previous type is unknown but every read is satisfied now', () => {
    const d = only(check(users(undefined), users(userShape())));
    expect(d.status).toBe('unknown');
    expect(d.required).toBe(false);
  });

  it('is unknown when a read field loses its type', () => {
    expect(outcome(only(check(users(userShape()), users(userShape({ name: unknown })))))).toBe(
      'unknown/high/required',
    );
  });

  it('uses the file list for endpoints whose type is unknown on both sides', () => {
    const run = (changes?: Parameters<typeof check>[2]) =>
      check(users(undefined), users(undefined), changes);
    expect(outcome(only(run({ changes: [change(SERVICE)] })))).toBe('unknown/high/required');
    expect(run({ changes: [change('docs/x.md')] })).toEqual([]);
    expect(outcome(only(run()))).toBe('unknown/medium/optional');
  });

  it('does not call a removed field harmless when the use of the response is not visible', () => {
    const silent = webRepo([call(USER_ROUTE, `${CLIENT}:7`)]);
    expect(outcome(only(check(users(userShape(), silent), users(renamed, silent))))).toBe(
      'warning/medium/optional',
    );
    const unclear = webRepo([call(USER_ROUTE, `${CLIENT}:7`, { reads: ['email'] })], {
      diagnostics: [diagnostic('unknown_consumer_type', WEB, `${CLIENT}:7`)],
    });
    expect(outcome(only(check(users(userShape(), unclear), users(renamed, unclear))))).toBe(
      'unknown/high/required',
    );
    expect(
      only(check(users(userShape(), unclear), users(userShape({ more: str }), unclear))).status,
    ).toBe('passed');
  });

  it('mentions a removed field inside an object that is passed on as a whole', () => {
    const before = obj({ user: obj({ name: str, email: str }) });
    const after = obj({ user: obj({ name: str }) });
    expect(
      outcome(only(check(users(before, reading('user')), users(after, reading('user'))))),
    ).toBe('warning/medium/optional');
    expect(
      only(check(users(before, reading('user.name')), users(after, reading('user.name')))).status,
    ).toBe('passed');
  });
});

describe('removed endpoints', () => {
  const without = (...added: ReturnType<typeof endpoint>[]) => {
    const api = apiRepo(userShape());
    return { ...api, endpoints: [api.endpoints[0]!, ...added] };
  };

  it('fails for a linked consumer and suggests the replacement', () => {
    const moved = endpoint('GET /api/members/:param', `${ROUTES}:20`, { response: userShape() });
    const d = only(check(users(userShape()), [without(moved), webRepo([readsName()])]));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.title).toContain('was removed');
    expect(d.summary).toContain('Possible replacement: GET /api/members/:param');
    expect(d.summary).toContain(`${WEB} ${CLIENT}:7`);
  });

  it('fails when only the method changed', () => {
    const d = only(
      check(users(userShape()), [
        without(endpoint('POST /api/users/:param', `${ROUTES}:20`)),
        webRepo([readsName()]),
      ]),
    );
    expect(d.summary).toContain('Possible replacement: POST /api/users/:param');
  });

  it('fails when the request would silently fall through to a route with a parameter', () => {
    const me = webRepo([call('GET /api/users/me', `${CLIENT}:7`, { reads: ['name'] })]);
    const base = apiRepo(userShape());
    base.endpoints.push(endpoint('GET /api/users/me', `${ROUTES}:10`, { response: userShape() }));
    const d = only(check([base, me], [apiRepo(userShape()), me]));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.summary).toContain('would now reach GET /api/users/:param');
  });

  it('compares instead of failing when the route is registered for all methods now', () => {
    const all = (response: Shape) => [
      without(endpoint('ALL /api/users/:param', `${ROUTES}:20`, { response })),
      webRepo([readsName()]),
    ];
    expect(only(check(users(userShape()), all(userShape()))).status).toBe('passed');
    expect(only(check(users(userShape()), all(renamed))).details.missingReads).toMatchObject([
      { field: 'name' },
    ]);
  });

  it('compares with the former route when a new one takes over its requests', () => {
    const me = webRepo([call('GET /api/users/me', `${CLIENT}:7`, { reads: ['name'] })]);
    const head = apiRepo(userShape());
    head.endpoints.push(endpoint('GET /api/users/me', `${ROUTES}:10`, { response: renamed }));
    const d = only(check([apiRepo(userShape()), me], [head, me]));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.key).toContain('GET /api/users/me');
  });

  it('is unknown when a route or file of the producer became unreadable at the same time', () => {
    const head = { ...without(), diagnostics: [diagnostic('dynamic_route', API, `${ROUTES}:20`)] };
    const d = only(check(users(userShape()), [head, webRepo([readsName()])]));
    expect(outcome(d)).toBe('unknown/high/required');
    expect(d.title).toContain('may have been removed');
  });
});

describe('endpoints missing from a repository at its size limit', () => {
  const limit: Diagnostic = {
    level: 'warning',
    code: 'file_limit',
    message: '3 files of this repository were not loaded: file limit reached.',
  };
  const web = webRepo([readsName()]);
  const base = { ...apiRepo(userShape()), diagnostics: [limit] };
  const head = {
    ...base,
    endpoints: [base.endpoints[0]!],
    modules: base.modules.filter((m) => m.file !== ROUTES),
  };

  it('are unknown when their file may only have been left out', () => {
    for (const changes of [undefined, [change('src/lib/added.ts', 'added')]]) {
      const d = only(check([base, web], [head, web], changes ? { changes } : {}));
      expect(outcome(d)).toBe('unknown/high/required');
    }
  });

  it('are proven to be removed when the pull request deletes the file', () => {
    const changes = [change(ROUTES, 'removed')];
    const d = only(check([base, web], [head, web], { changes }));
    expect(outcome(d)).toBe('failed/critical/required');
  });

  it('are proven to be removed when the file is still there without the route', () => {
    const kept = { ...head, modules: base.modules };
    const changes = [change(ROUTES)];
    const d = only(check([base, web], [kept, web], { changes }));
    expect(outcome(d)).toBe('failed/critical/required');
  });
});

describe('without a known consumer', () => {
  it('warns once about a removal or a breaking change, never about additions', () => {
    const nobody = webRepo([]);
    const changed = only(check(users(userShape(), nobody), users(renamed, nobody)));
    expect(outcome(changed)).toBe('warning/low/optional');
    expect(changed.summary).toContain('no known consumer in connected repositories');
    expect(changed.details.consumer).toBeNull();
    const removed = only(
      check(
        users(userShape(), nobody),
        [apiRepo(undefined, { endpoints: [] }), nobody].map((m, i) =>
          i === 0 ? { ...m, endpoints: [apiRepo(undefined).endpoints[0]!] } : m,
        ),
      ),
    );
    expect(outcome(removed)).toBe('warning/medium/optional');
    expect(check(users(userShape(), nobody), users(userShape({ more: str }), nobody))).toEqual([]);
    expect(check([], users(userShape(), nobody))).toEqual([]);
  });

  it('does not add a warning when the consumer was removed together with the endpoint', () => {
    const base = users(userShape());
    const head = [
      { ...apiRepo(undefined), endpoints: [apiRepo(undefined).endpoints[0]!] },
      webRepo([]),
    ];
    expect(outcome(only(check(base, head)))).toBe('warning/medium/optional');
  });
});

describe('ambiguous calls', () => {
  const other = repo('acme/legacy', {
    endpoints: [
      endpoint(USER_ROUTE, 'src/x.ts:1', { repoKey: 'acme/legacy', response: userShape() }),
    ],
  });

  it('warns instead of blocking, and names the candidates', () => {
    const d = only(check([...users(userShape()), other], [...users(renamed), other]));
    expect(outcome(d)).toBe('warning/medium/optional');
    expect(d.details.candidates).toEqual([`${API} ${USER_ROUTE}`, `acme/legacy ${USER_ROUTE}`]);
    expect(d.relatedNodeIds).toContain(nodeId.endpoint(API, 'GET', '/api/users/:param'));
  });

  it('stays silent when the pull request touches none of the candidates', () => {
    expect(check([...users(userShape()), other], [...users(userShape()), other])).toEqual([]);
  });

  it('warns about a remote host instead of blaming our endpoint', () => {
    const web = webRepo([
      call(USER_ROUTE, `${CLIENT}:7`, {
        rawUrl: '"https://api.example.com/api/users/1"',
        hadBaseUrlPrefix: true,
        reads: ['name'],
      }),
    ]);
    const d = only(check(users(userShape(), web), users(renamed, web)));
    expect(outcome(d)).toBe('warning/medium/optional');
    expect(d.summary).toContain('api.example.com');
  });
});

describe('determinism and robustness', () => {
  const project = (response: Shape) => [
    apiRepo(response),
    webRepo([
      readsName(),
      call(USER_ROUTE, 'src/b.ts:3', { reads: ['email', 'id'], expected: userShape() }),
      call('GET /api/health', 'src/c.ts:1', { reads: ['status'] }),
      call('GET /missing', 'src/d.ts:1'),
    ]),
    repo('acme/admin', {
      modules: [mod('acme/admin', 'src/x.ts')],
      consumers: [call(USER_ROUTE, 'src/x.ts:1', { repoKey: 'acme/admin', reads: ['email'] })],
    }),
  ];

  it('gives the same drafts for shuffled input and does not modify it', () => {
    const [base, head] = [project(userShape()), project(renamed)];
    const copy = structuredClone([base, head]);
    const expected = check(base, head);
    expect(expected.map((d) => d.status)).toEqual(['passed', 'failed', 'failed']);
    for (let seed = 1; seed <= 20; seed += 1) {
      expect(check(shuffledModels(base, seed), shuffledModels(head, seed * 3))).toEqual(expected);
    }
    expect([base, head]).toEqual(copy);
  });

  it('keeps prototype names apart from real fields', () => {
    const web = reading('constructor', '__proto__.polluted');
    const d = only(
      check(
        users(obj({ ['__proto__']: obj({ polluted: str }), constructor: str }), web),
        users(obj({ id: str }), web),
      ),
    );
    expect(d.status).toBe('failed');
    expect(d.details.missingReads).toMatchObject([
      { field: '__proto__' },
      { field: 'constructor' },
    ]);
    expect(({} as Record<string, unknown>).polluted).toBeUndefined();
  });

  it('limits the evidence size for thousands of reads', () => {
    const web = reading(
      ...Array.from({ length: 5_000 }, (_, i) => `name@src/f${i}.tsx:${i}`),
      ...Array.from({ length: 500 }, (_, i) => `gone${i}`),
    );
    const d = only(check(users(userShape(), web), users(renamed, web)));
    expect(d.status).toBe('failed');
    expect(JSON.stringify(d).length).toBeLessThan(700_000);
    expect(d.summary.length).toBeLessThan(2_000);
  });
});
