/**
 * Which endpoints does a change reach through the files that wire an Express app together? The graph
 * has no edge for "mounts", so these tests fix both sides: no route is reached only because its
 * file sits in the same app, and no route that may be affected is passed over in silence.
 */
import { nodeId, type ChangedNode } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { buildDependencyGraph } from '../../src/graph/buildGraph';
import { traceImpact } from '../../src/graph/impact';
import type { RepoModel } from '../../src/types';
import { API, call, endpoint, mod, obj, repo, str, WEB } from './builders';

const APP = 'src/app.ts';
const INDEX = 'src/routes/index.ts';
const USERS = 'src/routes/users.ts';
const ORDERS = 'src/routes/orders.ts';
const AUTH = 'src/auth.ts';
const LOG = 'src/log.ts';
const STORE = 'src/store.ts';

const HEALTH = nodeId.endpoint(API, 'GET', '/health');
const USER = nodeId.endpoint(API, 'GET', '/users/:param');
const ORDER = nodeId.endpoint(API, 'GET', '/orders/:param');
const MONITOR = nodeId.module(WEB, 'src/monitor.ts');

/** app.ts serves /health itself and mounts routes/index.ts, which collects the two routers. */
const modules: Record<string, string[]> = {
  [APP]: [INDEX, LOG],
  [INDEX]: [USERS, ORDERS, AUTH],
  [USERS]: [STORE],
  [ORDERS]: [],
  [AUTH]: [],
  [LOG]: [],
  [STORE]: [],
};

const api = (over: Record<string, string[]> = {}, dependsOn: string[] = [USERS]): RepoModel =>
  repo(API, {
    modules: Object.entries({ ...modules, ...over }).map(([file, imports]) =>
      mod(API, file, imports),
    ),
    endpoints: [
      endpoint('GET /health', `${APP}:8`, { response: obj({ ok: str }) }),
      endpoint('GET /users/:param', `${USERS}:5`, { responseDependsOn: dependsOn }),
      endpoint('GET /orders/:param', `${ORDERS}:5`),
    ],
  });
const monitor = repo(WEB, {
  modules: [mod(WEB, 'src/monitor.ts')],
  consumers: [call('GET /health', 'src/monitor.ts:3')],
});

function trace(file: string, head = api(), base = head) {
  const changed: ChangedNode[] = [
    { nodeId: nodeId.module(API, file), reason: 'file_modified' as const },
  ];
  const graphOf = (model: RepoModel) => buildDependencyGraph([model, monitor]).graph;
  const { impact, openMounts } = traceImpact(graphOf(head), changed, { baseGraph: graphOf(base) });
  return {
    reached: impact.impacted.map((n) => n.nodeId),
    open: openMounts.map((m) => `${m.file} > ${m.router}`).sort(),
    limitations: impact.limitations.join('\n'),
  };
}

describe('a module that collects routers', () => {
  it('does not carry a change of one router to the routes of the app', () => {
    const { reached, open } = trace(USERS);
    expect(reached).toContain(USER);
    expect(reached).toContain(nodeId.module(API, APP));
    for (const id of [HEALTH, ORDER, MONITOR]) expect(reached).not.toContain(id);
    expect(open).toEqual([]);
  });

  it('does not carry its own change to the routes of the app, and names the routes it mounts', () => {
    const { reached, open } = trace(INDEX);
    for (const id of [HEALTH, MONITOR]) expect(reached).not.toContain(id);
    expect(open).toEqual([`${INDEX} > ${ORDERS}`, `${INDEX} > ${USERS}`]);
  });

  it('is still recognised when its only router was deleted', () => {
    const base = api({ [INDEX]: [USERS] });
    const head = api({ [INDEX]: [] });
    head.modules = head.modules.filter((m) => m.file !== USERS);
    head.endpoints = head.endpoints.filter((e) => e.handlerFile !== USERS);
    expect(trace(USERS, head, base).reached).not.toContain(HEALTH);
  });
});

describe('middleware', () => {
  it('reports the routes behind it instead of calling the change fully traced', () => {
    const { reached, open, limitations } = trace(AUTH);
    expect(reached).not.toContain(USER);
    expect(open).toEqual([`${INDEX} > ${ORDERS}`, `${INDEX} > ${USERS}`]);
    expect(limitations).toContain(
      `${INDEX} is affected and loads the routes in ${ORDERS} and ${USERS}. ` +
        'Whether the change reaches those routes, for example as middleware, was not traced',
    );
  });

  it('reaches the routes of the app itself, and names the collector behind it', () => {
    const { reached, open } = trace(LOG);
    for (const id of [HEALTH, MONITOR]) expect(reached).toContain(id);
    expect(open).toEqual([`${APP} > ${INDEX}`]);
  });
});

describe('importers of a router that do not collect it', () => {
  it('passes on a change of a service that takes a type from the router calling it', () => {
    // store.ts imports users.ts for a type, and users.ts imports store.ts to call it.
    const { reached, open } = trace(STORE, api({ [STORE]: [USERS] }));
    expect(reached).toContain(USER);
    expect(reached).not.toContain(HEALTH);
    expect(open).toEqual([]);
  });

  it('passes on a change of a file that shapes a response', () => {
    const shape = 'src/shape.ts';
    const head = api({ [shape]: [ORDERS], [USERS]: [shape] }, [USERS, shape]);
    // The other route has no response that could be traced to the file, only the import.
    head.endpoints.push(endpoint('DELETE /users/:param', `${USERS}:9`));
    const { reached } = trace(shape, head);
    expect(reached).toContain(USER);
    expect(reached).toContain(nodeId.endpoint(API, 'DELETE', '/users/:param'));
  });
});
