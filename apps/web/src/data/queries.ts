import type {
  AuditLogDTO,
  Paginated,
  ProjectGraphDTO,
  PullRequestSummaryDTO,
  ReleaseDTO,
} from '@bifrost/shared';
import { WorkspaceError } from './errors';
import { toRelease, toSummary } from './derive';
import type {
  AuditFilters,
  PageFilters,
  PullRequestFilters,
  ReleaseFilters,
  WorkspaceState,
} from './types';

/** Filtering, sorting and paging. The same rules the REST contract describes, applied in memory. */

export function paginate<T>(
  items: readonly T[],
  { page = 1, pageSize = 20 }: PageFilters,
): Paginated<T> {
  const size = Math.max(1, Math.min(100, Math.floor(pageSize) || 20));
  const totalPages = Math.max(1, Math.ceil(items.length / size));
  // A page number from an old URL lands on the last page instead of on nothing.
  const current = Math.max(1, Math.min(totalPages, Math.floor(page) || 1));
  return {
    items: items.slice((current - 1) * size, current * size),
    page: current,
    pageSize: size,
    total: items.length,
    totalPages,
  };
}

const matches = (query: string | null | undefined, ...fields: Array<string | null>) => {
  const words = (query ?? '').toLowerCase().split(/\s+/).filter(Boolean);
  const text = fields.join(' ').toLowerCase();
  return words.every((w) => text.includes(w));
};

export function listPullRequests(
  state: WorkspaceState,
  f: PullRequestFilters,
): Paginated<PullRequestSummaryDTO> {
  const sort = f.sort ?? 'updatedAt';
  const direction = f.order === 'asc' ? 1 : -1;
  const items = Object.values(state.pulls)
    .filter(
      (p) =>
        (!f.projectId || p.projectId === f.projectId) && (!f.state || p.githubState === f.state),
    )
    .map((p) => toSummary(state, p))
    .filter((p) => !f.decision || p.decision === f.decision)
    .filter((p) => matches(f.q, p.title, `#${p.number}`, p.author, p.repoFullName, p.headBranch))
    .sort((a, b) => {
      const [x, y] = [a[sort] ?? 0, b[sort] ?? 0];
      const order =
        typeof x === 'number' && typeof y === 'number' ? x - y : String(x).localeCompare(String(y));
      return direction * order || a.id.localeCompare(b.id);
    });
  return paginate(items, f);
}

export function listReleases(state: WorkspaceState, f: ReleaseFilters): Paginated<ReleaseDTO> {
  const items = state.releases
    .map((r) => toRelease(state, r))
    .filter(
      (r) =>
        (!f.projectId || r.projectId === f.projectId) && (!f.outcome || r.outcome === f.outcome),
    )
    .filter((r) => matches(f.q, r.title, `#${r.prNumber}`, r.repoFullName, r.mergeSha))
    .sort((a, b) => b.mergedAt.localeCompare(a.mergedAt));
  return paginate(items, f);
}

export function listAudit(state: WorkspaceState, f: AuditFilters): Paginated<AuditLogDTO> {
  const items = state.audit
    .filter(
      (e) =>
        (!f.action || e.action === f.action) &&
        (!f.targetType || e.target.type === f.targetType) &&
        (!f.targetId || e.target.id === f.targetId),
    )
    .filter(
      (e) =>
        !f.q ||
        matches(
          f.q,
          `#${e.seq}`,
          e.action,
          e.actor.name,
          e.target.type,
          JSON.stringify(e.metadata),
        ),
    )
    .reverse();
  return paginate(items, f);
}

export function projectGraph(state: WorkspaceState, projectId: string): ProjectGraphDTO {
  const stored = state.graphs[projectId];
  if (!stored)
    throw new WorkspaceError('not_found', 'This project does not exist in the workspace.');
  const { nodes, edges } = stored.graph;
  const byKind: Record<string, number> = {};
  for (const n of nodes) byKind[n.kind] = (byKind[n.kind] ?? 0) + 1;
  return {
    ...stored,
    stats: {
      nodes: nodes.length,
      edges: edges.length,
      byKind,
      inferredEdges: edges.filter((e) => e.confidence === 'inferred').length,
    },
  };
}
