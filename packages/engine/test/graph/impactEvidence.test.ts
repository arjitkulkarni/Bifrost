import { nodeId } from '@bifrost/shared';
import { describe, expect, it } from 'vitest';
import { buildDependencyGraph } from '../../src/graph/buildGraph';
import { deriveChangedNodes } from '../../src/graph/changedNodes';
import { traceImpact } from '../../src/graph/impact';
import { impactEvidence } from '../../src/graph/impactEvidence';
import type { Diagnostic, FileChange, RepoModel } from '../../src/types';
import {
  API,
  apiRepo,
  BASE_SHA,
  call,
  change,
  CLIENT,
  diagnostic,
  HEAD_SHA,
  readsName,
  repo,
  ROUTES,
  SERVICE,
  userShape,
  WEB,
  webRepo,
} from './builders';

const THIRD = 'acme/other';

/** The evidence for editing `changes` in the API while the repositories look like `head`. */
function evidenceFor(
  changes: FileChange[],
  {
    api = {},
    web = {},
    others = [],
  }: {
    api?: Partial<RepoModel>;
    web?: Partial<RepoModel>;
    others?: RepoModel[];
  } = {},
) {
  const head = [apiRepo(userShape(), api), webRepo([readsName()], web), ...others];
  const { graph } = buildDependencyGraph(head);
  const changed = deriveChangedNodes({ base: head, head, changes, contractChanges: [], graph });
  return impactEvidence({
    head,
    graph,
    baseGraph: graph,
    changes,
    ...traceImpact(graph, changed, { baseGraph: graph }),
    prRepoKey: API,
    baseSha: BASE_SHA,
    headSha: HEAD_SHA,
  });
}

const limit: Diagnostic = {
  level: 'warning',
  code: 'file_limit',
  message: '5 files of this repository were not loaded: file limit of 10 reached.',
};
const places = (e: ReturnType<typeof evidenceFor>) =>
  (e?.details.unresolved as Array<{ repoKey: string; file: string; line: number }>).map(
    (u) => `${u.repoKey} ${u.file}:${u.line}`,
  );

describe('impactEvidence', () => {
  it('passes when everything was traced, and names the way into the other repository', () => {
    const found = evidenceFor([change(SERVICE)])!;
    expect(found).toMatchObject({
      key: `impact:${API}`,
      category: 'impact',
      status: 'passed',
      severity: 'info',
      required: false,
      title: `Every changed file was traced, and the change reaches ${WEB}`,
      relatedNodeIds: [nodeId.module(API, SERVICE)],
      details: {
        changedNodes: 1,
        repositories: [API, WEB],
        crossedThrough: ['GET /api/users/:param'],
        unresolved: [],
        untracedFiles: [],
        partlyLoaded: [],
      },
    });
    expect(found.summary).toContain(`reaches ${WEB} through GET /api/users/:param`);
  });

  it('stays inside the repository when nothing else depends on the change', () => {
    const modules = [...apiRepo(userShape()).modules, tool];
    const found = evidenceFor([change(tool.file)], { api: { modules } })!;
    expect(found).toMatchObject({ status: 'passed' });
    expect(found.title).toBe(`Every changed file was traced within ${API}`);
    expect(found.details).toMatchObject({ repositories: [API], crossedThrough: [] });
  });

  it('is unknown when the change arrives in a file that loads routes it was not traced to', () => {
    const modules = [...apiRepo(userShape()).modules, tool];
    modules[0] = {
      ...modules[0]!,
      imports: [...modules[0]!.imports, { specifier: './tool', resolvedFile: tool.file, line: 2 }],
    };
    const found = evidenceFor([change(tool.file)], { api: { modules } })!;
    expect(found).toMatchObject({
      status: 'unknown',
      required: false,
      title: 'Part of the impact could not be traced',
      details: { untracedRoutes: [ROUTES] },
    });
    expect(found.summary).toContain(`src/app.ts loads the routes in ${ROUTES}.`);
  });

  it('does not depend on the order of the changed files, and counts each once', () => {
    const changes = ['src/b.css', 'src/a.css', SERVICE].map((path) => change(path));
    const expected = evidenceFor(changes)!;
    expect(expected.details).toMatchObject({ untracedFiles: ['src/a.css', 'src/b.css'] });
    expect(evidenceFor([...changes].reverse())).toEqual(expected);
    expect(evidenceFor([...changes, changes[1]!])).toEqual(expected);
  });

  it('says nothing when the change touches nothing but prose', () => {
    expect(evidenceFor([change('README.md')])).toBeUndefined();
  });

  it('is unknown when a request could not be read anywhere and an endpoint is affected', () => {
    const gap = { web: { diagnostics: [diagnostic('dynamic_url', WEB, `${CLIENT}:30`)] } };
    const found = evidenceFor([change(SERVICE)], gap)!;
    expect(found).toMatchObject({ status: 'unknown', severity: 'low', required: false });
    expect(places(found)).toEqual([`${WEB} ${CLIENT}:30`]);
    expect(found.summary).toContain('may hide further dependents');
    // app.ts serves /api/health, so that request could be the missing consumer as well.
    expect(evidenceFor([change('src/app.ts')], gap)?.status).toBe('unknown');
  });

  it('ignores gaps that cannot hide a dependent of this change', () => {
    const other = repo(THIRD, {
      diagnostics: [
        diagnostic('unresolved_import', THIRD, 'src/a.ts:1'),
        diagnostic('unsupported_migration', THIRD, 'migrations/1.js:1'),
      ],
    });
    const api = { diagnostics: [diagnostic('dynamic_route', API, 'src/legacy.ts:3')] };
    const web = {
      diagnostics: [{ ...diagnostic('dynamic_url', WEB, `${CLIENT}:8`), level: 'info' as const }],
    };
    const found = evidenceFor([change(SERVICE)], { api, web, others: [other] })!;
    expect(found.status).toBe('passed');
    expect(places(found)).toEqual([]);
  });

  it('counts an unmapped route only when its file is affected', () => {
    const api = { diagnostics: [diagnostic('dynamic_route', API, `${ROUTES}:40`)] };
    expect(places(evidenceFor([change(SERVICE)], { api }))).toEqual([`${API} ${ROUTES}:40`]);
  });

  it('warns when the changed code itself could not be read, and cites the line', () => {
    const api = { diagnostics: [diagnostic('parse_error', API, `${SERVICE}:12`)] };
    const found = evidenceFor([change(SERVICE)], { api })!;
    expect(found).toMatchObject({
      status: 'warning',
      severity: 'medium',
      title: '1 changed file could not be read completely',
      source: { repoKey: API, file: SERVICE, line: 12 },
    });
    // Listed once, although it is also a gap of the repository.
    expect(places(found)).toEqual([`${API} ${SERVICE}:12`]);
  });

  it('warns when a changed file is missing because of a size limit', () => {
    const changes = [change('src/zebra.ts')];
    const found = evidenceFor(changes, { api: { diagnostics: [limit] } })!;
    expect(found.status).toBe('warning');
    expect(places(found)).toEqual([`${API} src/zebra.ts:1`]);
    // Without a limit the file was left out on purpose, for example because it is build output.
    expect(evidenceFor(changes)).toMatchObject({
      status: 'unknown',
      details: { untracedFiles: ['src/zebra.ts'] },
    });
  });

  it('mentions a partly loaded repository only when a dependent could be in it', () => {
    const other = repo(THIRD, { diagnostics: [limit] });
    expect(evidenceFor([change(SERVICE)], { others: [other] })).toMatchObject({
      status: 'unknown',
      details: { partlyLoaded: [THIRD] },
    });
    // A file without any endpoint behind it cannot be used from another repository.
    const isolated = evidenceFor([change('src/tool.ts')], {
      api: { modules: [...apiRepo(userShape()).modules, tool], endpoints: [] },
      web: { consumers: [call('GET /api/x', `${CLIENT}:1`)] },
      others: [other],
    });
    expect(isolated).toMatchObject({ status: 'passed', details: { partlyLoaded: [] } });
  });

  it('lists a removed file as traced, because its dependents are known from the base', () => {
    const found = evidenceFor([change(ROUTES, 'removed')])!;
    expect(found.details).toMatchObject({ untracedFiles: [] });
  });
});

const tool = { repoKey: API, file: 'src/tool.ts', imports: [], exports: [], isTest: false };
