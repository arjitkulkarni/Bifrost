import { useMemo } from 'react';
import { DECISION_LOOK } from '@/components/ui';
import { useProjects, usePullRequests } from '@/data/hooks';
import { pluralize } from '@/lib/format';

export interface SearchHit {
  id: string;
  kind: 'pull-request' | 'project';
  title: string;
  detail: string;
  to: string;
}

const MAX_PULL_REQUESTS = 6;
/** Shown before anything is typed. */
const RECENT_PULL_REQUESTS = 3;

/** Pull requests and projects of the workspace that match, for the command palette. */
export function useWorkspaceSearch(query: string): { hits: SearchHit[]; searching: boolean } {
  const q = query.trim();
  const pulls = usePullRequests({ q, pageSize: q ? MAX_PULL_REQUESTS : RECENT_PULL_REQUESTS });
  const projects = useProjects();

  const hits = useMemo(() => {
    const words = q.toLowerCase().split(/\s+/).filter(Boolean);
    const matches = (hit: SearchHit) => {
      const text = `${hit.title} ${hit.detail}`.toLowerCase();
      return words.every((word) => text.includes(word));
    };
    const projectHits = (projects.data ?? []).map<SearchHit>((project) => ({
      id: project.id,
      kind: 'project',
      title: project.name,
      detail: pluralize(project.repositoryCount, 'repository', 'repositories'),
      to: `/app/projects/${project.id}`,
    }));
    const pullHits = (pulls.data?.items ?? []).map<SearchHit>((pull) => ({
      id: pull.id,
      kind: 'pull-request',
      title: pull.title,
      detail: [
        `${pull.repoFullName} #${pull.number}`,
        pull.decision && DECISION_LOOK[pull.decision].label,
      ]
        .filter(Boolean)
        .join(', '),
      to: `/app/pull-requests/${pull.id}`,
    }));
    // While a new search is running the hook still returns the previous page; hide those.
    const current = pulls.isPlaceholderData ? pullHits.filter(matches) : pullHits;
    return q ? [...current, ...projectHits.filter(matches)] : current;
  }, [q, pulls.data, pulls.isPlaceholderData, projects.data]);
  return { hits, searching: pulls.isPending || pulls.isPlaceholderData };
}
