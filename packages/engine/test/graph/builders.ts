import {
  parseRepoConfig,
  type BifrostRepoConfig,
  type BifrostRepoConfigInput,
  type HttpMethod,
  type Shape,
  type SourceLocation,
} from '@bifrost/shared';
import type {
  ConsumerCall,
  Diagnostic,
  EndpointInfo,
  FileChange,
  FileChangeStatus,
  ModuleInfo,
  RepoModel,
  TestFileInfo,
} from '../../src/types';

/**
 * Hand-built repository models for graph and contract tests. Extraction has its own tests; here
 * every fact is written down, so a failing test points at the graph or the contract rules.
 */

export const API = 'acme/customer-api';
export const WEB = 'acme/customer-web';
export const BASE_SHA = 'base000aaaa';
export const HEAD_SHA = 'head111bbbb';

// ── shapes ──

export const str: Shape = { kind: 'string' };
export const num: Shape = { kind: 'number' };
export const bool: Shape = { kind: 'boolean' };
export const nil: Shape = { kind: 'null' };
export const unknown: Shape = { kind: 'unknown' };
export const lit = (literal: string | number | boolean): Shape => ({ kind: 'literal', literal });
export const arr = (element: Shape): Shape => ({ kind: 'array', element });
export const union = (...options: Shape[]): Shape => ({ kind: 'union', options });

/** `{ 'name?': str }` declares an optional field. */
export function obj(
  fields: Record<string, Shape>,
  at?: { repoKey?: string; file: string; line: number },
): Shape {
  const properties: NonNullable<Shape['properties']> = Object.create(null);
  Object.keys(fields).forEach((key, i) => {
    properties[key.replace(/\?$/, '')] = {
      shape: fields[key]!,
      optional: key.endsWith('?'),
      ...(at ? { location: { repoKey: at.repoKey ?? API, file: at.file, line: at.line + i } } : {}),
    };
  });
  return { kind: 'object', properties };
}

// ── repository models ──

export function config(
  components: Array<{
    id: string;
    paths: string[];
    criticality?: 'low' | 'medium' | 'high' | 'critical';
  }>,
  rest: Partial<BifrostRepoConfigInput> = {},
): BifrostRepoConfig {
  const parsed = parseRepoConfig({
    components: components.map((c) => ({ name: `The ${c.id}`, kind: 'service', ...c })),
    ...rest,
  });
  if (!parsed.ok) throw new Error(parsed.issues.join('; '));
  return parsed.config;
}

export const repo = (repoKey: string, parts: Partial<RepoModel> = {}): RepoModel => ({
  repoKey,
  sha: HEAD_SHA,
  config: null,
  modules: [],
  endpoints: [],
  consumers: [],
  envRefs: [],
  dbModels: [],
  dbAccesses: [],
  migrations: [],
  tests: [],
  diagnostics: [],
  ...parts,
});

export const mod = (
  repoKey: string,
  file: string,
  imports: string[] = [],
  parts: Partial<ModuleInfo> = {},
): ModuleInfo => ({
  repoKey,
  file,
  imports: imports.map((resolvedFile, i) => ({
    specifier: `./${resolvedFile}`,
    resolvedFile,
    line: i + 1,
  })),
  exports: [],
  isTest: false,
  ...parts,
});

export const at = (repoKey: string, place: string): SourceLocation => {
  const [file, line] = place.split(':') as [string, string | undefined];
  return { repoKey, file, line: Number(line ?? 1) };
};

/** endpoint('GET /api/users/:param', 'src/routes/users.ts:12', { response }) */
export function endpoint(
  route: string,
  place: string,
  parts: Partial<EndpointInfo> = {},
): EndpointInfo {
  const [method, path] = route.split(' ') as [HttpMethod, string];
  const repoKey = parts.repoKey ?? API;
  const location = at(repoKey, place);
  return {
    repoKey,
    method,
    path,
    rawPath: path,
    handlerFile: location.file,
    location,
    responseSource: parts.response ? 'inferred' : 'unknown',
    responseDependsOn: [location.file],
    ...parts,
  };
}

/** call('GET /api/users/:param', 'src/api/users.ts:7', { reads: ['name@src/User.tsx:9'] }) */
export function call(
  request: string,
  place: string,
  parts: Omit<Partial<ConsumerCall>, 'reads'> & { reads?: string[] } = {},
): ConsumerCall {
  const [method, path] = request.split(' ') as [HttpMethod, string];
  const { reads = [], ...rest } = parts;
  const repoKey = rest.repoKey ?? WEB;
  const location = at(repoKey, place);
  return {
    repoKey,
    file: location.file,
    location,
    method,
    path,
    rawUrl: path,
    hadBaseUrlPrefix: false,
    reads: reads.map((read) => {
      const [field, where = place] = read.split('@') as [string, string | undefined];
      return { path: field.split('.'), location: at(repoKey, where) };
    }),
    ...rest,
  };
}

export const testFile = (repoKey: string, file: string, importedFiles: string[]): TestFileInfo => ({
  repoKey,
  file,
  importedFiles,
});

export const diagnostic = (
  code: Diagnostic['code'],
  repoKey: string,
  place: string,
): Diagnostic => ({
  level: 'warning',
  code,
  message: `${code} in ${place}`,
  location: at(repoKey, place),
});

export const change = (
  path: string,
  status: FileChangeStatus = 'modified',
  parts: Partial<FileChange> = {},
): FileChange => ({ repoKey: API, path, status, ...parts });

// ── the canonical project: an API and the web app that reads user.name from it ──

export const SERVICE = 'src/services/userService.ts';
export const ROUTES = 'src/routes/users.ts';
export const CLIENT = 'src/api/users.ts';
export const CARD = 'src/components/UserCard.tsx';
export const USER_ROUTE = 'GET /api/users/:param';

export const userShape = (fields: Record<string, Shape> = {}): Shape =>
  obj({ id: str, name: str, email: str, ...fields }, { file: SERVICE, line: 10 });

export function apiRepo(response: Shape | undefined, parts: Partial<RepoModel> = {}): RepoModel {
  return repo(API, {
    config: config([{ id: 'api', paths: ['src/**'] }]),
    modules: [
      mod(API, 'src/app.ts', [ROUTES], { componentKey: 'api' }),
      mod(API, ROUTES, [SERVICE], { componentKey: 'api' }),
      mod(API, SERVICE, [], { componentKey: 'api' }),
    ],
    endpoints: [
      endpoint('GET /api/health', 'src/app.ts:5', { response: obj({ status: str }) }),
      endpoint(USER_ROUTE, `${ROUTES}:20`, {
        ...(response ? { response } : {}),
        responseLocation: at(API, `${ROUTES}:24`),
        responseDependsOn: [ROUTES, SERVICE],
      }),
    ],
    ...parts,
  });
}

export function webRepo(consumers: ConsumerCall[], parts: Partial<RepoModel> = {}): RepoModel {
  return repo(WEB, {
    config: config([{ id: 'web', paths: ['src/**'] }]),
    modules: [
      mod(WEB, 'src/App.tsx', [CARD, CLIENT], { componentKey: 'web' }),
      mod(WEB, CARD, [], { componentKey: 'web' }),
      mod(WEB, CLIENT, [], { componentKey: 'web' }),
      mod(WEB, 'src/unrelated.ts', [], { componentKey: 'web' }),
    ],
    consumers,
    ...parts,
  });
}

export const readsName = () => call(USER_ROUTE, `${CLIENT}:7`, { reads: [`name@${CARD}:9`] });

/** Deterministic shuffle, so that a failing order can be reproduced. */
export function shuffled<T>(items: readonly T[], seed: number): T[] {
  const out = [...items];
  let state = seed;
  for (let i = out.length - 1; i > 0; i -= 1) {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    const j = state % (i + 1);
    [out[i], out[j]] = [out[j]!, out[i]!];
  }
  return out;
}

/** Shuffles the models and every list inside them. */
export const shuffledModels = (models: readonly RepoModel[], seed: number): RepoModel[] =>
  shuffled(models, seed).map((m) => ({
    ...m,
    modules: shuffled(m.modules, seed + 1).map((x) => ({
      ...x,
      imports: shuffled(x.imports, seed + 2),
    })),
    endpoints: shuffled(m.endpoints, seed + 3).map((e) => ({
      ...e,
      responseDependsOn: shuffled(e.responseDependsOn, seed + 4),
    })),
    consumers: shuffled(m.consumers, seed + 5).map((c) => ({
      ...c,
      reads: shuffled(c.reads, seed + 6),
    })),
    envRefs: shuffled(m.envRefs, seed + 7),
    dbModels: shuffled(m.dbModels, seed + 8),
    dbAccesses: shuffled(m.dbAccesses, seed + 9),
    migrations: shuffled(m.migrations, seed + 10),
    tests: shuffled(m.tests, seed + 11),
    diagnostics: shuffled(m.diagnostics, seed + 12),
  }));
