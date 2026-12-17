import type {
  EarlierDecisionDTO,
  EvidenceCategory,
  EvidenceRecordDTO,
  PlannedCheck,
  TimelineEventDTO,
  ValidationPlan,
} from '@bifrost/shared';
import type { Actor } from './actor';
import {
  approvalState,
  derivePull,
  isRunActive,
  toApprovals,
  toRiskEvidence,
  toSummary,
} from './derive';
import { explain } from './explain';
import { canonicalJson, sha256Hex } from './hash';
import { stableId } from './ids';
import { impactSubgraph } from './impact';
import type { PullRequestReport, RunProgress, StoredPull, WorkspaceState } from './types';

/** Assembles the full report of one pull request of the sample workspace. */

const plural = (n: number, one: string) => `${n} ${one}${n === 1 ? '' : 's'}`;

const REASONS: Record<EvidenceCategory, string> = {
  api_contract: 'The change touches an endpoint that another component calls.',
  database_migration: 'The change alters stored data.',
  tests: 'Changed files are covered by this test suite.',
  typecheck: 'TypeScript files changed.',
  build: 'Files that end up in the production bundle changed.',
  environment: 'The component reads environment variables.',
  preview: 'The component is deployed to a preview.',
  integration: 'The change affects a flow that crosses a service boundary.',
  security: 'The change touches authentication, secrets or a public route.',
  impact: 'Runs for every pull request.',
};

const RUNNER_KINDS = {
  tests: 'unit_tests',
  typecheck: 'typecheck',
  build: 'build',
  integration: 'integration_tests',
  database_migration: 'migration_up_down',
} as const;

/** What was going to be checked, which is knowable even before any check reports. */
export function planOf(pull: StoredPull): ValidationPlan {
  const checks = pull.evidence.map<PlannedCheck>((e) => {
    const runnerKind = RUNNER_KINDS[e.category as keyof typeof RUNNER_KINDS];
    const command = e.reproduce?.command;
    return {
      checkId: e.key,
      category: e.category,
      name: e.checkName,
      // A manual override changes who reported the result, not who was supposed to.
      executor: e.executor,
      repoKey: e.source?.repoKey ?? pull.repoKey,
      required: e.required,
      reason: REASONS[e.category],
      targetNodeIds: e.relatedNodeIds,
      ...(runnerKind ? { runnerKind } : {}),
      ...(command ? { command, timeoutSeconds: 600 } : {}),
    };
  });
  const targeted = new Set(
    pull.evidence.filter((e) => e.category !== 'impact').flatMap((e) => e.relatedNodeIds),
  );
  const unvalidatedNodeIds = pull.impact.impacted
    .map((n) => n.nodeId)
    .filter((id) => /^(component|endpoint|collection):/.test(id) && !targeted.has(id));
  return {
    checks,
    unvalidatedNodeIds,
    notes:
      unvalidatedNodeIds.length > 0
        ? [
            unvalidatedNodeIds.length === 1
              ? '1 affected part has no check that can validate it.'
              : `${unvalidatedNodeIds.length} affected parts have no check that can validate them.`,
          ]
        : [],
  };
}

const ACTION_TITLES = {
  approve: 'Approved',
  request_changes: 'Changes requested',
  block: 'Blocked by a reviewer',
  override_approve: 'Approved by override',
} as const;

function timelineOf(
  state: WorkspaceState,
  pull: StoredPull,
  decision: string,
  score: number,
): TimelineEventDTO[] {
  const release = state.releases.find((r) => r.pullRequestId === pull.id);
  const events: TimelineEventDTO[] = [
    {
      at: pull.openedAt,
      type: 'opened',
      title: `Opened #${pull.number}`,
      detail: `${pull.headBranch} into ${pull.baseBranch}`,
      actor: pull.author,
    },
    ...pull.events,
    ...pull.runs.flatMap<TimelineEventDTO>((run) => [
      {
        at: run.startedAt ?? run.createdAt,
        type: 'validation_started',
        title: 'Validation started',
        detail: `${plural(run.checksPlanned, 'check')} for ${run.headSha.slice(0, 7)}`,
      },
      ...(run.finishedAt
        ? [
            {
              at: run.finishedAt,
              type: 'validation_finished',
              title: 'Validation finished',
              detail: `${run.checksCompleted} of ${run.checksPlanned} checks gave a result`,
            },
          ]
        : []),
    ]),
    ...(isRunActive(pull)
      ? []
      : [
          {
            at: pull.assessedAt,
            type: 'decision',
            title: `Decision: ${decision}`,
            detail: `Risk score ${score}`,
          },
        ]),
    ...pull.approvals.map<TimelineEventDTO>((a) => ({
      at: a.createdAt,
      type: 'approval',
      title: ACTION_TITLES[a.action],
      ...(a.comment ? { detail: a.comment } : {}),
      actor: a.user.name,
    })),
    ...(pull.mergedAt
      ? [
          {
            at: pull.mergedAt,
            type: 'merged',
            title: `Merged into ${pull.baseBranch}`,
            ...(pull.mergedBy ? { actor: pull.mergedBy } : {}),
          },
        ]
      : []),
    ...(pull.githubState === 'closed'
      ? [{ at: pull.updatedAt, type: 'closed', title: 'Closed without merging' }]
      : []),
    ...(release?.outcomeRecordedAt
      ? [
          {
            at: release.outcomeRecordedAt,
            type: 'outcome',
            title: `Release outcome: ${release.outcome.replace('_', ' ')}`,
            ...(release.outcomeNote ? { detail: release.outcomeNote } : {}),
          },
        ]
      : []),
  ];
  // Stable sort: events that share a timestamp keep the causal order they were listed in.
  return events.sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
}

const needsFix = (e: EvidenceRecordDTO) => e.status !== 'passed' && e.status !== 'skipped';

function progressOf(pull: StoredPull): RunProgress | null {
  const run = isRunActive(pull) ? pull.runs[pull.runs.length - 1] : undefined;
  return run
    ? {
        stage: run.status === 'queued' ? 'waiting' : 'checking',
        headSha: run.headSha,
        done: run.checksCompleted,
        planned: run.checksPlanned,
        runner: run.runner,
        runUrl: run.externalRunUrl,
        stalled: false,
      }
    : null;
}

/** The last decision for another commit. The audit log is where earlier decisions are kept. */
function earlierDecision(state: WorkspaceState, pull: StoredPull): EarlierDecisionDTO | null {
  for (const entry of [...state.audit].reverse()) {
    if (entry.action !== 'decision.recorded' || entry.target.id !== pull.id) continue;
    const { decision, score, headSha } = entry.metadata as Partial<EarlierDecisionDTO>;
    if (decision && typeof score === 'number' && headSha && headSha !== pull.headSha)
      return { decision, score, headSha, createdAt: entry.createdAt };
  }
  return null;
}

export async function buildReport(
  state: WorkspaceState,
  pull: StoredPull,
  actor: Actor,
): Promise<PullRequestReport> {
  const { assessment, evidence: all, policy, criticality } = derivePull(state, pull);
  // derivePull stands in "not run" for checks that are still out, so that the score counts them as
  // missing. In the report they are listed as waiting, because that is what they are.
  const { arrived } = pull;
  const evidence = arrived ? all.filter((e) => arrived.includes(e.key)) : all;
  const plan = planOf(pull);
  const project = state.graphs[pull.projectId];
  const affected = Object.fromEntries(
    pull.impact.affectedComponents.map((id) => [id, criticality[id] ?? 'medium']),
  );
  const inputHash = await sha256Hex(
    canonicalJson({
      calculationVersion: assessment.calculationVersion,
      criticality: affected,
      evidence: all.map(toRiskEvidence),
      impact: pull.impact,
      policy,
    }),
  );
  const fixable = pull.githubState === 'open' && pull.fix !== null && pull.evidence.some(needsFix);
  return {
    pullRequest: { ...toSummary(state, pull), body: pull.body },
    changes: pull.changes,
    impact: pull.impact,
    impactGraph: project ? impactSubgraph(project.graph, pull.impact) : null,
    plan,
    validationRuns: [...pull.runs].reverse(),
    evidence,
    risk: {
      ...assessment,
      inputHash,
      id: stableId(`assessment:${pull.id}:${inputHash}`),
      pullRequestId: pull.id,
      headSha: pull.headSha,
      weights: policy.weights,
      createdAt: pull.assessedAt,
    },
    ai: isRunActive(pull) ? null : explain(pull, evidence, assessment),
    approvals: toApprovals(pull),
    approvalState: approvalState(pull, assessment.decision, policy, actor),
    timeline: timelineOf(state, pull, assessment.decision, assessment.score),
    suggestedFix: fixable
      ? {
          title: pull.fix!.title,
          commitMessage: pull.fix!.commitMessage,
          description: pull.fix!.description,
          files: pull.fix!.files,
        }
      : null,
    progress: progressOf(pull),
    provisional: arrived !== null,
    waiting: arrived ? plan.checks.filter((c) => !arrived.includes(c.checkId)) : [],
    earlierDecision: earlierDecision(state, pull),
    overriddenEvidenceIds: evidence
      .filter((e) => e.key in pull.overrides && !pull.arrived)
      .map((e) => e.evidenceId),
  };
}
