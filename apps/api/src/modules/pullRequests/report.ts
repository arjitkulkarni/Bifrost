import type {
  ComparedRepositoryDTO,
  EarlierDecisionDTO,
  PullRequestReportDTO,
} from '@bifrost/shared';
import {
  AiAnalysis,
  Approval,
  ChangeAnalysis,
  EvidenceRecord,
  Project,
  Release,
  RiskAssessment,
  type IAiAnalysis,
  type IApproval,
  type IChangeAnalysis,
  type IEvidenceRecord,
  type IProject,
  type IPullRequest,
  type IRelease,
  type IRiskAssessment,
} from '../../db/models';
import { notFound } from '../../lib/errors';
import { toAiAnalysisDTO } from '../ai/mappers';
import { buildApprovalView, currentProblems, policyInEffect, type Viewer } from './approvalState';
import { currentResult, isPipelineWorking } from './current';
import { HISTORY_LIMIT, loadHistory, type History } from './history';
import {
  toChangedFileDTO,
  toEvidenceDTO,
  toPullRequestSummaryDTO,
  toRiskAssessmentDTO,
  toValidationRunDTO,
} from './mappers';
import { problemsOf } from './problems';
import { buildTimeline } from './timeline';

/**
 * The full report of one pull request, put together from what the pipeline and people have stored.
 *
 * The number of queries does not depend on how much there is: lists are read once and whole, and
 * nothing is looked up per item. What is shown together also belongs together. As long as the stored
 * result is for the current commit, evidence, impact, risk and explanation are those of its run,
 * even while a rerun is collecting new ones.
 */

type ReportProject = Pick<IProject, 'policy' | 'graphSnapshots' | 'graphGeneratedAt'>;
type ReleaseOutcomeRow = Pick<
  IRelease,
  'outcome' | 'outcomeNote' | 'outcomeRecordedAt' | 'outcomeRecordedBy'
>;

export async function loadReport(
  pullRequest: IPullRequest,
  viewer: Viewer | null,
): Promise<PullRequestReportDTO> {
  const { organizationId, _id: pullRequestId, headSha } = pullRequest;
  const owned = { organizationId, pullRequestId };
  const result = currentResult(pullRequest);

  const [history, project, assessment, explanation, approvals, release, working] =
    await Promise.all([
      loadHistory(pullRequest),
      Project.findOne({ _id: pullRequest.projectId, organizationId })
        .select('policy graphSnapshots graphGeneratedAt')
        .lean<ReportProject>(),
      result?.assessmentId
        ? RiskAssessment.findOne({
            _id: result.assessmentId,
            organizationId,
          }).lean<IRiskAssessment>()
        : null,
      result?.aiAnalysisId
        ? AiAnalysis.findOne({ _id: result.aiAnalysisId, organizationId }).lean<IAiAnalysis>()
        : null,
      Approval.find(owned).lean<IApproval[]>(),
      Release.findOne(owned)
        .select('outcome outcomeNote outcomeRecordedAt outcomeRecordedBy')
        .lean<ReleaseOutcomeRow>(),
      isPipelineWorking(pullRequest),
    ]);
  if (!project) throw notFound('Project');

  const newestRun = history.runs.find((run) => run.headSha === headSha);
  const runId = result?.validationRunId ?? newestRun?._id ?? null;
  const analysisId =
    result?.analysisId ??
    newestRun?.analysisId ??
    history.analyses.find((a) => a.headSha === headSha)?._id ??
    null;
  const [evidence, analysis] = await Promise.all([
    runId
      ? EvidenceRecord.find({ organizationId, validationRunId: runId })
          .sort({ sequence: 1 })
          .lean<IEvidenceRecord[]>()
      : [],
    analysisId
      ? ChangeAnalysis.findOne({ _id: analysisId, organizationId }).lean<IChangeAnalysis>()
      : null,
  ]);

  const view = buildApprovalView({
    pullRequest,
    approvals,
    policy: policyInEffect(pullRequest, project.policy, assessment?.policy),
    // The evidence is here already, so it does not have to be read a second time.
    problems:
      assessment && String(assessment.validationRunId) === String(runId)
        ? problemsOf(assessment, evidence)
        : await currentProblems(pullRequest, assessment),
    working,
    viewer,
  });
  // Written for another run it would cite evidence that is not here, and for another decision it
  // would explain one that no longer stands.
  const explains =
    explanation !== null &&
    String(explanation.validationRunId) === String(runId) &&
    explanation.decisionAtGeneration === result?.decision;

  return {
    pullRequest: { ...toPullRequestSummaryDTO(pullRequest), body: pullRequest.body },
    changes: (analysis?.changes ?? []).map(toChangedFileDTO),
    impact: analysis?.impact ?? null,
    impactGraph: analysis?.impactGraph ?? null,
    plan: analysis?.plan ?? null,
    validationRuns: history.runs.map(toValidationRunDTO),
    evidence: evidence.map(toEvidenceDTO),
    risk: assessment ? toRiskAssessmentDTO(assessment) : null,
    ai: explains ? toAiAnalysisDTO(explanation) : null,
    approvals: view.approvals,
    approvalState: view.state,
    timeline: buildTimeline({
      pullRequest,
      log: history.log.toReversed(),
      analyses: history.analyses.toReversed(),
      runs: history.runs.toReversed(),
      assessments: history.assessments.toReversed(),
      approvals,
      release,
    }),
    limitations: limitationsOf(analysis, {
      resultIsGone: Boolean(result?.assessmentId) && !assessment,
      historyWasCut: history.wasCut,
    }),
    comparedWith: analysis ? comparedWith(pullRequest, analysis, project) : [],
    earlierDecision: earlierDecision(pullRequest, history),
  };
}

/** What the analysis could not see, and what this report had to leave out. */
function limitationsOf(
  analysis: IChangeAnalysis | null,
  report: { resultIsGone: boolean; historyWasCut: boolean },
): string[] {
  const all = [...(analysis?.limitations ?? []), ...(analysis?.impact.limitations ?? [])];
  if (report.resultIsGone) {
    all.push(
      'The evidence behind this decision was deleted after the retention period. The decision itself is kept.',
    );
  }
  if (report.historyWasCut) {
    all.push(
      `This pull request has a long history. Runs and timeline show the newest ${HISTORY_LIMIT} entries of each kind.`,
    );
  }
  return [...new Set(all)];
}

/**
 * A decision is only as current as the code it was checked against. The last graph sync knows where
 * the other repositories are now. A sync from before the analysis knows less than the analysis does,
 * so it says nothing, and a finished pull request is not going to be analysed again.
 */
function comparedWith(
  pullRequest: IPullRequest,
  analysis: IChangeAnalysis,
  project: ReportProject,
): ComparedRepositoryDTO[] {
  const { graphGeneratedAt, graphSnapshots } = project;
  const syncIsNewer = !graphGeneratedAt || graphGeneratedAt >= analysis.createdAt;
  const canMoveOn = pullRequest.githubState === 'open' && syncIsNewer;
  return (analysis.snapshots ?? [])
    .filter((snapshot) => snapshot.repoKey !== pullRequest.repoKey)
    .map((snapshot) => {
      const now = graphSnapshots?.[snapshot.repoKey];
      return {
        repositoryId: String(snapshot.repositoryId),
        repoFullName: snapshot.repoKey,
        branch: snapshot.branch,
        sha: snapshot.sha ?? null,
        movedOn: canMoveOn && Boolean(snapshot.sha && now) && now !== snapshot.sha,
      };
    });
}

function earlierDecision(pullRequest: IPullRequest, history: History): EarlierDecisionDTO | null {
  const earlier = history.assessments.find((a) => a.headSha !== pullRequest.headSha);
  return earlier
    ? {
        decision: earlier.decision,
        score: earlier.score,
        headSha: earlier.headSha,
        createdAt: earlier.createdAt.toISOString(),
      }
    : null;
}
