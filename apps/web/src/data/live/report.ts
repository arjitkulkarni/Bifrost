import type { PrPipelineState, PullRequestReportDTO } from '@bifrost/shared';
import type { PullRequestReport, RunProgress } from '../types';

/** Turns the API's report into the one the screens read, which is the same for the sample. */

const STAGE: Partial<Record<PrPipelineState, RunProgress['stage']>> = {
  received: 'waiting',
  analysing: 'reading',
  validating: 'checking',
  assessing: 'deciding',
};

const STALLED_MS = 60_000;

function progressOf(dto: PullRequestReportDTO): RunProgress | null {
  const { githubState, pipelineState, headSha, updatedAt } = dto.pullRequest;
  const stage = STAGE[pipelineState];
  if (!stage || githubState !== 'open') return null;
  // Until the change has been read, the newest run is still the one of the commit before.
  const run =
    stage === 'checking' || stage === 'deciding'
      ? dto.validationRuns.find((r) => r.headSha === headSha)
      : undefined;
  return {
    stage,
    headSha,
    done: run?.checksCompleted ?? 0,
    planned: run?.checksPlanned ?? null,
    runner: run?.runner ?? null,
    runUrl: run?.externalRunUrl ?? null,
    stalled: stage === 'waiting' && Date.now() - Date.parse(updatedAt) > STALLED_MS,
  };
}

export function toReport(dto: PullRequestReportDTO): PullRequestReport {
  const progress = progressOf(dto);
  const reported = new Set(dto.evidence.map((e) => e.key));
  return {
    ...dto,
    progress,
    provisional: false,
    // During a rerun the report still holds the last result, in which every check has answered.
    waiting: progress ? (dto.plan?.checks.filter((c) => !reported.has(c.checkId)) ?? []) : [],
    // Only the sample knows a fix and lets a result be changed by hand.
    suggestedFix: null,
    overriddenEvidenceIds: [],
  };
}

const EXPLANATION_PATIENCE_MS = 2 * 60_000;

/**
 * The explanation is written after the decision, so there is a moment with the one but not the
 * other. Past this time it is missing and not merely late.
 */
export const isExplanationPending = (report: PullRequestReport, now = Date.now()): boolean =>
  report.ai === null &&
  report.risk !== null &&
  report.progress === null &&
  now - Date.parse(report.risk.createdAt) < EXPLANATION_PATIENCE_MS;
