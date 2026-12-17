import type {
  AiAnalysisResponseDTO,
  AnalysePullRequestInput,
  ApprovalDTO,
  ClosePullRequestInput,
  CreateApprovalInput,
  EvidenceStatus,
  Paginated,
  PullRequestReportDTO,
  PullRequestSummaryDTO,
  ValidationRunDTO,
} from '@bifrost/shared';
import { api } from '@/lib/api';
import { findPull } from '../actions/common';
import { createApproval, setEvidenceOutcome } from '../actions/reviews';
import { applyFix, rerunValidation } from '../actions/runs';
import { getActingUser } from '../actor';
import { toApprovals } from '../derive';
import { isExplanationPending, toReport } from '../live/report';
import { listPullRequests } from '../queries';
import { buildReport } from '../report';
import { useChange, useRead } from '../source';
import type { PullRequestFilters, PullRequestReport } from '../types';
import { startRun } from '../workspace';

/** Pull requests: the list, the report, runs, reviews and the explanation. */

const pullPath = (id: string) => `/pull-requests/${encodeURIComponent(id)}`;

const WORKING = new Set(['received', 'analysing', 'validating', 'assessing']);
/** An open pull request whose newest commit has no decision yet. */
export const isBeingAnalysed = (p: PullRequestSummaryDTO) =>
  p.githubState === 'open' && WORKING.has(p.pipelineState);

export const usePullRequests = (filters: PullRequestFilters = {}) =>
  useRead<Paginated<PullRequestSummaryDTO>>(
    ['pull-requests', filters],
    {
      sample: (s) => listPullRequests(s, filters),
      live: (signal) => api.get('/pull-requests', { query: { ...filters }, signal }),
    },
    {
      keepPrevious: true,
      poll: (page) => (page?.items.some(isBeingAnalysed) ? 5_000 : 30_000),
    },
  );

interface ReportOptions {
  /** For screens that read many reports at once: look less often, because each one is a request. */
  calm?: boolean;
}

export const usePullRequest = (
  id: string | null | undefined,
  { calm = false }: ReportOptions = {},
) =>
  useRead<PullRequestReport>(
    ['pull-request', id],
    {
      sample: (s) => buildReport(s, findPull(s, id!), getActingUser()),
      live: async (signal) =>
        toReport(await api.get<PullRequestReportDTO>(pullPath(id!), { signal })),
    },
    {
      enabled: Boolean(id),
      poll: (report) => {
        if (!report) return false;
        if (report.progress) return calm ? 5_000 : 1_500;
        if (isExplanationPending(report)) return calm ? 10_000 : 3_000;
        return 30_000;
      },
    },
  );

const play = (run: ValidationRunDTO | void) => {
  if (run) startRun(run.pullRequestId, run.id);
};

/**
 * mutate(). Reads the branch again and checks its newest commit. Resolves when the run is queued;
 * the results then arrive in the report.
 */
export const useRerunValidation = (pullRequestId: string) =>
  useChange<void, ValidationRunDTO | void>({
    sample: (s, _, ctx) => rerunValidation(s, pullRequestId, ctx),
    afterSample: play,
    live: async () => {
      await api.post(`${pullPath(pullRequestId)}/rerun`);
    },
  });

/** Sample only. mutate(). Pushes the prepared fix as a new head commit and checks it. */
export const useApplyFix = (pullRequestId: string) =>
  useChange<void, ValidationRunDTO | void>({
    sample: (s, _, ctx) => applyFix(s, pullRequestId, ctx),
    afterSample: play,
  });

/** Sample only. mutate({ evidenceId, status }). Choosing the reported status again removes it. */
export const useSetEvidenceOutcome = (pullRequestId: string) =>
  useChange({
    sample: (s, v: { evidenceId: string; status: EvidenceStatus }, ctx) =>
      setEvidenceOutcome(s, pullRequestId, v, ctx),
  });

/** mutate({ action, comment, headSha }). headSha is the commit the reviewer was looking at. */
export const useCreateApproval = (pullRequestId: string) =>
  useChange<CreateApprovalInput, ApprovalDTO>({
    sample: (s, v, ctx) => {
      const { state, result, audit } = createApproval(s, pullRequestId, v, ctx);
      const recorded = toApprovals(state.pulls[pullRequestId]!).find((a) => a.id === result.id)!;
      return { state, result: recorded, audit };
    },
    live: (v) => api.post(`${pullPath(pullRequestId)}/approvals`, v),
  });

/**
 * Live only. mutate({ repositoryId, number }) for a pull request on GitHub, or
 * mutate({ repositoryId, headRef, title, baseRef? }) for a branch of a local repository.
 */
export const useAnalysePullRequest = () =>
  useChange({
    live: (v: AnalysePullRequestInput) =>
      api.post<PullRequestSummaryDTO>('/pull-requests/analyse', v),
  });

/** Live only, and only for local repositories: GitHub reports the end of a pull request itself. */
export const useClosePullRequest = (pullRequestId: string) =>
  useChange({
    live: (v: ClosePullRequestInput) =>
      api.post<PullRequestSummaryDTO>(`${pullPath(pullRequestId)}/close`, v),
  });

const EXPLANATION_STEP_MS = 1_500;
const EXPLANATION_GIVE_UP_MS = 60_000;

/** Live only. mutate(). Resolves when the new explanation is there, or after a minute without. */
export const useRegenerateExplanation = (pullRequestId: string) =>
  useChange({
    live: async (_: void) => {
      const read = async () =>
        (await api.get<AiAnalysisResponseDTO>(`${pullPath(pullRequestId)}/ai`)).analysis;
      const before = await read();
      await api.post(`${pullPath(pullRequestId)}/ai/regenerate`);
      for (let waited = 0; waited < EXPLANATION_GIVE_UP_MS; waited += EXPLANATION_STEP_MS) {
        await new Promise((resolve) => setTimeout(resolve, EXPLANATION_STEP_MS));
        const now = await read();
        if (now && (now.id !== before?.id || now.createdAt !== before.createdAt)) return true;
      }
      return false;
    },
  });
