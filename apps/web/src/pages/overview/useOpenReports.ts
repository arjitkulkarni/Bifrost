import { useState } from 'react';
import type { PullRequestSummaryDTO } from '@bifrost/shared';
import { isNotFound, usePullRequest, usePullRequests } from '@/data/hooks';
import type { PullRequestFilters, PullRequestReport } from '@/data/types';

/**
 * The reports of the open pull requests, riskiest first.
 *
 * A list entry says what was decided but not why, and the overview is about the why, so it reads
 * the reports themselves. Hooks have to be called a fixed number of times; unused slots get no id
 * and stay idle.
 */
const SLOTS = Array.from({ length: 12 }, (_, i) => i);
/** Without a score there is no place among the riskiest, but a failed analysis still needs somebody. */
const SLOTS_WITHOUT_SCORE = 4;

const RISKIEST: PullRequestFilters = { state: 'open', sort: 'riskScore', pageSize: SLOTS.length };
/** The API puts a missing score first when it sorts upwards. */
const WITHOUT_SCORE: PullRequestFilters = {
  ...RISKIEST,
  order: 'asc',
  pageSize: SLOTS_WITHOUT_SCORE,
};

export interface OpenReports {
  reports: PullRequestReport[];
  /** All open pull requests. */
  total: number;
  /** Those that are not read here, because there are more than slots. */
  beyond: number;
  /** Read here, but the answer was an error. */
  unavailable: number;
  /** New on the list and still being read. */
  arriving: number;
  /** Until everything was there once. What comes later joins what is on the page already. */
  loading: boolean;
  error: Error | null;
  retry: () => void;
  /** When the list was last answered. */
  checkedAt: number;
}

/** The slots for the riskiest, and some for those that have no score yet. */
function chosen(all: PullRequestSummaryDTO[], unscored: PullRequestSummaryDTO[]): string[] {
  const riskiest = all.filter((p) => p.riskScore !== null);
  const rest = [...unscored, ...all].filter((p) => p.riskScore === null).map((p) => p.id);
  const kept = [...new Set(rest)].slice(
    0,
    Math.max(SLOTS_WITHOUT_SCORE, SLOTS.length - riskiest.length),
  );
  return [...riskiest.slice(0, SLOTS.length - kept.length).map((p) => p.id), ...kept];
}

export function useOpenReports(): OpenReports {
  const riskiest = usePullRequests(RISKIEST);
  const total = riskiest.data?.total ?? 0;
  const crowded = total > SLOTS.length;
  // With the filters of the first list this is the same query, which costs nothing.
  const others = usePullRequests(crowded ? WITHOUT_SCORE : RISKIEST);
  const all = riskiest.data?.items ?? [];
  const ids = crowded ? chosen(all, others.data?.items ?? []) : all.map((p) => p.id);

  const slots = SLOTS.map((i) => usePullRequest(ids[i], { calm: true }));
  const used = slots.slice(0, ids.length);
  // One that was deleted or closed since the list was read is simply no longer part of it.
  const failed = used.filter((s) => s.isError && !isNotFound(s.error));
  const nothing = used.length > 0 && failed.length === used.length;
  const arriving = used.filter((s) => s.isPending).length;

  const complete = !riskiest.isPending && !(crowded && others.isPending) && arriving === 0;
  const [wasComplete, setWasComplete] = useState(false);
  if (complete && !wasComplete) setWasComplete(true);
  return {
    reports: used
      .map((s) => s.data)
      .filter((r): r is PullRequestReport => r?.pullRequest.githubState === 'open'),
    total,
    beyond: total - ids.length,
    unavailable: failed.length,
    arriving,
    loading: !complete && !wasComplete,
    error: riskiest.error ?? (nothing ? failed[0]!.error : null),
    retry: () => {
      for (const query of riskiest.isError ? [riskiest] : failed) void query.refetch();
    },
    checkedAt: riskiest.dataUpdatedAt,
  };
}
