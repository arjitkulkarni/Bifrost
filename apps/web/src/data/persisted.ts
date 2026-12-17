import type { StoredPull, WorkspaceState } from './types';

/**
 * What the store writes to localStorage, and the check that it can be used again.
 *
 * Anything can end up under a storage key: a half-finished write, a hand edit, data from another
 * build. A wrong shape has to be found here, where falling back to the samples is easy. Found
 * later, it is a crash on whichever page happens to read that collection first.
 */

export const STORAGE_VERSION = 1;

export type Collections = Omit<WorkspaceState, 'anchor' | 'pulls'>;

export interface Persisted {
  version: number;
  anchor: string;
  /** Collections that differ from the seed, whole. */
  collections: Partial<Collections>;
  /** Pull requests that differ from the seed, by id. */
  pulls: Record<string, StoredPull>;
}

type Kind = 'string' | 'number' | 'boolean' | 'object' | 'array';
/** Fields a screen reads without asking whether they exist. Nullable fields are left out. */
type Shape = Readonly<Record<string, Kind>>;

const kindOf = (value: unknown) =>
  value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value;

const isRecord = (value: unknown): value is Record<string, unknown> => kindOf(value) === 'object';

const fits = (value: unknown, shape: Shape) =>
  isRecord(value) && Object.entries(shape).every(([key, kind]) => kindOf(value[key]) === kind);

const NAMED: Shape = { id: 'string', name: 'string', createdAt: 'string' };
const AUDIT_ENTRY: Shape = {
  id: 'string',
  seq: 'number',
  action: 'string',
  actor: 'object',
  target: 'object',
  metadata: 'object',
  prevHash: 'string',
  hash: 'string',
  createdAt: 'string',
};
const PULL: Shape = {
  id: 'string',
  projectId: 'string',
  repoKey: 'string',
  number: 'number',
  title: 'string',
  body: 'string',
  headSha: 'string',
  githubState: 'string',
  openedAt: 'string',
  updatedAt: 'string',
  decidedAt: 'string',
  assessedAt: 'string',
  changes: 'array',
  impact: 'object',
  runs: 'array',
  evidence: 'array',
  overrides: 'object',
  approvals: 'array',
  events: 'array',
};

const listOf = (shape: Shape) => (value: unknown) =>
  Array.isArray(value) && value.every((item) => fits(item, shape));

const CHECKS: Record<keyof Collections, (value: unknown) => boolean> = {
  organization: (value) =>
    fits(value, { ...NAMED, slug: 'string', settings: 'object' }) &&
    fits((value as Record<string, unknown>).settings, {
      aiEnabled: 'boolean',
      dataRetentionDays: 'number',
    }),
  projects: listOf({ ...NAMED, slug: 'string', description: 'string', policy: 'object' }),
  repositories: listOf({
    id: 'string',
    projectId: 'string',
    repoKey: 'string',
    fullName: 'string',
    configIssues: 'array',
  }),
  components: listOf({
    id: 'string',
    projectId: 'string',
    repositoryId: 'string',
    repoKey: 'string',
    nodeId: 'string',
    name: 'string',
    kind: 'string',
    paths: 'array',
    criticality: 'string',
  }),
  graphs: (value) =>
    isRecord(value) &&
    Object.values(value).every(
      (stored) =>
        fits(stored, { graph: 'object', snapshots: 'object', limitations: 'array' }) &&
        fits((stored as Record<string, unknown>).graph, { nodes: 'array', edges: 'array' }),
    ),
  releases: listOf({
    id: 'string',
    pullRequestId: 'string',
    mergeSha: 'string',
    outcome: 'string',
    outcomeNote: 'string',
    deployments: 'array',
  }),
  members: listOf({ userId: 'string', name: 'string', email: 'string', role: 'string' }),
  webhooks: listOf({
    ...NAMED,
    url: 'string',
    events: 'array',
    active: 'boolean',
    failureCount: 'number',
  }),
  apiKeys: listOf({ ...NAMED, prefix: 'string', scopes: 'array' }),
  // The seed always records something, so an empty log cannot be a saved one.
  audit: (value) => listOf(AUDIT_ENTRY)(value) && (value as unknown[]).length > 0,
  tampered: (value) => value === null || fits(value, AUDIT_ENTRY),
};

/** Null when the text is not something this version of the store wrote. */
export function parsePersisted(raw: string): Persisted | null {
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!fits(value, { version: 'number', anchor: 'string', collections: 'object', pulls: 'object' }))
    return null;
  const { version, anchor, collections, pulls } = value as unknown as Persisted;
  const usable =
    version === STORAGE_VERSION &&
    !Number.isNaN(Date.parse(anchor)) &&
    Object.entries(collections).every(([key, held]) => CHECKS[key as keyof Collections]?.(held)) &&
    Object.values(pulls).every((pull) => fits(pull, PULL));
  return usable ? { version, anchor, collections, pulls } : null;
}
