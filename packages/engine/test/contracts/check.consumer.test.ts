import type { Shape } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import type { ConsumerCall, RepoModel } from '../../src/types';
import {
  API,
  apiRepo,
  arr,
  call,
  CARD,
  change,
  CLIENT,
  config,
  endpoint,
  mod,
  nil,
  num,
  obj,
  readsName,
  repo,
  ROUTES,
  SERVICE,
  str,
  union,
  USER_ROUTE,
  userShape,
  WEB,
  webRepo,
} from '../graph/builders';
import { check, only, outcome } from './scenario';

/** A pull request in the web repository; the API is the same before and after. */
function webChange(
  before: ConsumerCall[],
  after: ConsumerCall[],
  response: Shape | undefined = userShape(),
) {
  const api = apiRepo(response);
  return check([api, webRepo(before)], [api, webRepo(after)], { pr: WEB });
}
const reads = (...fields: string[]) => call(USER_ROUTE, `${CLIENT}:7`, { reads: fields });

describe('a pull request in the consumer repository', () => {
  it('fails when it starts reading a field that the endpoint does not return', () => {
    const d = only(webChange([reads('name')], [reads('name', `nickname@${CARD}:12`)]));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.summary).toContain('starts reading nickname');
    expect(d.source).toMatchObject({ repoKey: WEB, file: CARD, line: 12 });
    expect(d.details.missingReads).toMatchObject([{ field: 'nickname' }]);
  });

  it('fails for a new file with a wrong read, and passes for one with correct reads', () => {
    expect(only(webChange([], [reads('nickname')])).status).toBe('failed');
    const d = only(webChange([], [reads('name')]));
    expect(outcome(d)).toBe('passed/info/required');
    expect(d.summary).toContain(`${WEB} ${CLIENT} reads: name`);
  });

  it('does not check consumers that the pull request leaves alone', () => {
    const untouched = call(USER_ROUTE, 'src/old.ts:1', { reads: ['nickname'] });
    const drafts = webChange([untouched], [untouched, reads('name')]);
    expect(drafts.map((d) => d.details.consumer)).toEqual([
      { repoKey: WEB, file: CLIENT, line: 7 },
    ]);
    expect(webChange([untouched], [untouched])).toEqual([]);
  });

  it('is not blamed for an old problem when it edits the file or moves the call', () => {
    const old = only(webChange([reads('nickname')], [reads('nickname', 'name')]));
    expect(outcome(old)).toBe('warning/medium/optional');
    const moved = call(USER_ROUTE, 'src/api/moved.ts:1', { reads: ['nickname'] });
    expect(outcome(only(webChange([reads('nickname')], [moved])))).toBe('warning/medium/optional');
  });

  it('ignores code that only moved to other lines', () => {
    expect(
      webChange(
        [reads('name')],
        [call(USER_ROUTE, `${CLIENT}:70`, { reads: [`name@${CLIENT}:71`] })],
      ),
    ).toEqual([]);
  });

  it('reports an edited consumer even if its use of the API stays the same', () => {
    const api = apiRepo(userShape());
    const web = webRepo([readsName()]);
    const run = (path: string) =>
      check([api, web], [api, web], {
        pr: WEB,
        changes: [change(path, 'modified', { repoKey: WEB })],
      });
    expect(only(run(CLIENT)).status).toBe('passed');
    expect(only(run(CARD)).status).toBe('passed');
    expect(run('src/unrelated.ts')).toEqual([]);
    // A file with the same path in the other repository is another file.
    expect(run(SERVICE)).toEqual([]);
  });

  it('warns when the declared type does not match the endpoint', () => {
    const typed = (expected: Shape, ...fields: string[]) =>
      call(USER_ROUTE, `${CLIENT}:7`, { expected, reads: fields });
    expect(outcome(only(webChange([], [typed(obj({ id: num }), 'id')])))).toBe(
      'warning/medium/optional',
    );
    expect(outcome(only(webChange([], [typed(obj({ id: str, nickname: str }), 'id')])))).toBe(
      'warning/medium/optional',
    );
    const nullable = webChange(
      [],
      [typed(obj({ name: str }), 'name')],
      obj({ name: union(str, nil) }),
    );
    expect(only(nullable).summary).toContain('may be null');
    expect(only(webChange([], [typed(obj({ name: str }), 'name')])).status).toBe('passed');
  });

  it('is unknown but not required when the endpoint has no known type', () => {
    const api = apiRepo(undefined);
    const d = only(check([api, webRepo([])], [api, webRepo([reads('name')])], { pr: WEB }));
    expect(d.status).toBe('unknown');
    expect(d.required).toBe(false);
  });

  it('warns about a new call that no connected repository serves', () => {
    const wrongMethod = only(webChange([], [call('DELETE /api/users/:param', `${CLIENT}:9`)]));
    expect(outcome(wrongMethod)).toBe('warning/medium/optional');
    expect(wrongMethod.summary).toContain('The path exists, but only for GET');
    const typo = only(
      webChange(
        [reads('name')],
        [call('GET /api/user/:param', `${CLIENT}:7`, { reads: ['name'] })],
      ),
    );
    expect(typo.title).toBe('No connected repository serves GET /api/user/:param');
  });

  it('stays silent about third-party hosts, old unserved calls and projects without an API', () => {
    const stripe = call('POST /v1/charges', `${CLIENT}:9`, {
      rawUrl: "'https://api.stripe.com/v1/charges'",
      hadBaseUrlPrefix: true,
    });
    expect(webChange([], [stripe])).toEqual([]);
    const missing = call('GET /nowhere', `${CLIENT}:9`);
    expect(webChange([missing], [missing])).toEqual([]);
    expect(check([webRepo([])], [webRepo([missing])], { pr: WEB })).toEqual([]);
  });
});

describe('producer and consumer in one repository', () => {
  const mono = (
    response: Shape | undefined,
    consumers: ConsumerCall[],
    routes?: RepoModel['endpoints'],
  ) => {
    const api = apiRepo(response);
    const client = mod(API, 'web/client.ts', [], { componentKey: 'web' });
    return repo(API, {
      ...api,
      config: config([
        { id: 'api', paths: ['src/**'] },
        { id: 'web', paths: ['web/**'] },
      ]),
      modules: [...api.modules, client],
      endpoints: routes ?? api.endpoints,
      consumers,
    });
  };
  const own = (...fields: string[]) =>
    call(USER_ROUTE, 'web/client.ts:3', { repoKey: API, reads: fields });

  it('passes when both sides are renamed together', () => {
    const d = only(
      check(
        [mono(userShape(), [own('name')])],
        [mono(obj({ id: str, fullName: str }), [own('fullName')])],
      ),
    );
    expect(outcome(d)).toBe('passed/info/required');
  });

  it('asks to check code that changed together with the type it reads', () => {
    const changes = [change(SERVICE), change('web/client.ts')];
    const before = [mono(userShape(), [own('name')])];
    const after = [mono(userShape({ name: num }), [own('name')])];
    expect(outcome(only(check(before, after, { changes })))).toBe('warning/medium/optional');
    expect(outcome(only(check(before, after, { changes: [change(SERVICE)] })))).toBe(
      'failed/critical/required',
    );
  });

  it('fails when a new endpoint does not return what its waiting consumer reads', () => {
    const response = obj({ fullName: str });
    const d = only(check([mono(userShape(), [own('name')], [])], [mono(response, [own('name')])]));
    expect(outcome(d)).toBe('failed/critical/required');
    expect(d.summary).toContain('The new endpoint does not return name');
  });

  it('warns about a removed endpoint whose only consumer was adapted', () => {
    const moved = endpoint('GET /api/people/:param', `${ROUTES}:20`, { response: userShape() });
    const after = { ...own('name'), path: '/api/people/:param', rawUrl: '/api/people/1' };
    const drafts = check([mono(userShape(), [own('name')])], [mono(userShape(), [after], [moved])]);
    expect(drafts.map((d) => `${d.key} ${d.status}`)).toEqual([
      `contract:GET /api/health:${API}:no-known-consumer warning`,
      `contract:GET /api/people/:param:${API}/web/client.ts passed`,
      `contract:${USER_ROUTE}:${API}:no-known-consumer warning`,
    ]);
  });
});

describe('several consumers and calls', () => {
  it('produces one draft per consumer file, each with its own result', () => {
    const web = webRepo([
      reads('name'),
      call(USER_ROUTE, 'src/admin.ts:2', { reads: ['email'] }),
      call('GET /api/health', 'src/status.ts:2', { reads: ['status'] }),
    ]);
    const drafts = check([apiRepo(userShape()), web], [apiRepo(obj({ id: str, email: str })), web]);
    expect(drafts.map((d) => `${d.key} ${d.status}`)).toEqual([
      `contract:${USER_ROUTE}:${WEB}/src/admin.ts passed`,
      `contract:${USER_ROUTE}:${WEB}/${CLIENT} failed`,
    ]);
  });

  it('keeps two calls on one line apart', () => {
    const list = endpoint('GET /api/users', `${ROUTES}:9`, { response: arr(userShape()) });
    const both = webRepo([
      call(USER_ROUTE, `${CLIENT}:7`, { reads: ['name'] }),
      call('GET /api/users', `${CLIENT}:7`, { reads: ['email'] }),
    ]);
    const api = (response: Shape) => {
      const model = apiRepo(response);
      return { ...model, endpoints: [...model.endpoints, list] };
    };
    const d = only(check([api(userShape()), both], [api(obj({ id: str, name: str })), both]));
    expect(d.status).toBe('passed');
    expect(d.details.consumers).toEqual([{ repoKey: WEB, file: CLIENT, line: 7, reads: 'name' }]);
  });
});
