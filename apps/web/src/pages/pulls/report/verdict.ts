import type {
  ApprovalDTO,
  Decision,
  EvidenceCategory,
  EvidenceRecordDTO,
  EvidenceStatus,
  PlannedCheck,
  Severity,
} from '@bifrost/shared';
import { evidenceFacts, leadSentence, type EvidenceFact } from '@/components/domain/evidenceFacts';
import type { PullRequestReport, RunProgress, SuggestedFix } from '@/data/types';
import { pluralize } from '@/lib/format';

/**
 * Turns a report into the two things a reader wants first: the main reason for the decision in
 * one sentence, and what has to happen next. Everything is read from the assessment, so this
 * wording can never disagree with the decision itself.
 */

const SEVERITIES: readonly Severity[] = ['info', 'low', 'medium', 'high', 'critical'];

export const isMissing = (status: EvidenceStatus) => status === 'not_run' || status === 'unknown';

/** One check of a report: with its result, or without one while it is still out. */
export interface CheckSlot {
  /** The same from run to run, so that a plate can turn from the old result to the new one. */
  key: string;
  name: string;
  category: EvidenceCategory;
  required: boolean;
  nodeIds: string[];
  record: EvidenceRecordDTO | null;
}

/** Every check in a steady order: a result takes the place its check had while it was waiting. */
export function checksOf({ evidence, plan, waiting }: PullRequestReport): CheckSlot[] {
  const order = new Map(plan?.checks.map((check, i) => [check.checkId, i]));
  // What the plan does not list was read from the code. It is there from the start, so it is first.
  const place = (slot: CheckSlot) => order.get(slot.key) ?? -1;
  return [
    ...evidence.map<CheckSlot>((e) => ({
      key: e.key,
      name: e.checkName,
      category: e.category,
      required: e.required,
      nodeIds: e.relatedNodeIds,
      record: e,
    })),
    ...waiting.map<CheckSlot>((check) => ({
      key: check.checkId,
      name: check.name,
      category: check.category,
      required: check.required,
      nodeIds: check.targetNodeIds,
      record: null,
    })),
  ].sort((a, b) => place(a) - place(b));
}

/**
 * How far the run is. During a rerun the report still shows the last result, so only the run itself
 * knows. Otherwise the checks on the page are counted, and the numbers cannot disagree with them.
 */
export function tally(report: PullRequestReport): { done: number; planned: number | null } {
  const { progress, risk, provisional } = report;
  if (progress && risk && !provisional) return { done: progress.done, planned: progress.planned };
  const checks = checksOf(report);
  return { done: checks.filter((c) => c.record).length, planned: checks.length || null };
}

/**
 * The decision for the commit on screen. It outlives its assessment: after the retention period the
 * API deletes the evidence and the calculation, and keeps what was decided.
 */
export const decisionOf = ({ risk, pullRequest }: PullRequestReport): Decision | null =>
  risk?.decision ?? pullRequest.decision;

/** Whether the rules leave it to the reviewers. Everything else takes an override. */
export const isReady = (decision: Decision | null) =>
  decision === 'READY' || decision === 'READY_WITH_WARNINGS';

/** Why the last run gave up, in words a person can act on, or null when it did not. */
export const failureOf = ({ pullRequest }: PullRequestReport): string | null =>
  pullRequest.pipelineState === 'failed'
    ? (pullRequest.pipelineError ?? 'The analysis stopped before there was a decision.')
    : null;

/** Checks that will say something about this exact part and have not answered yet. */
export const awaitedFor = (report: PullRequestReport, nodeId: string): PlannedCheck[] =>
  report.waiting.filter((check) => check.targetNodeIds.includes(nodeId));

const bySeverity = (a: EvidenceRecordDTO, b: EvidenceRecordDTO) =>
  Number(b.status === 'failed') - Number(a.status === 'failed') ||
  SEVERITIES.indexOf(b.severity) - SEVERITIES.indexOf(a.severity) ||
  a.evidenceId.localeCompare(b.evidenceId);

export interface Reason {
  headline: string;
  /** A sentence or two more. Where there are facts they say it better, so show those instead. */
  detail: string | null;
  /** What a long explanation comes down to. The whole of it is in the evidence. */
  facts: EvidenceFact[];
  /** The evidence the headline restates, or null when the score or a policy rule decided. */
  evidenceId: string | null;
  /** Further pieces of evidence that would lead to the same decision on their own. */
  others: string[];
}

/** What a person typed, closed like a sentence so that more text can follow it. */
export const asSentence = (text: string) =>
  /[.!?…]$/.test(text.trim()) ? text.trim() : `${text.trim()}.`;

const withoutStop = (sentence: string) => sentence.replace(/\.$/, '');

/** "type check, unit tests and build" */
export const listOf = (words: readonly string[]) =>
  words.length < 2 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;

/** A check name inside a sentence. An abbreviation such as "API contract" keeps its capitals. */
export const inSentence = (name: string) =>
  /^[A-Z][a-z]/.test(name) ? name.charAt(0).toLowerCase() + name.slice(1) : name;

/** About three lines in the decision panel. The API also writes whole paragraphs. */
const SHORT = 220;

/** A short summary as it is. Of a long one the facts, or its first sentence where it has none. */
export function inShort(record: EvidenceRecordDTO): Pick<Reason, 'detail' | 'facts'> {
  const summary = record.summary.trim();
  const isLong = summary.length > SHORT;
  return {
    detail: (isLong ? leadSentence(summary) : summary) || null,
    facts: isLong ? evidenceFacts(record) : [],
  };
}

function fromEvidence(items: EvidenceRecordDTO[]): Reason | null {
  const [worst, ...rest] = [...items].sort(bySeverity);
  if (!worst) return null;
  return {
    headline: withoutStop(worst.title),
    ...inShort(worst),
    evidenceId: worst.evidenceId,
    others: rest.map((e) => e.evidenceId),
  };
}

/** Why a check gave no result is what has to be put right, so that text is never shortened. */
function fromMissing(items: EvidenceRecordDTO[]): Reason | null {
  const reason = fromEvidence(items);
  if (!reason) return null;
  const names = [...new Set(items.map((e) => e.checkName))];
  const first = names[0]!;
  return {
    ...reason,
    headline:
      items.length === 1
        ? reason.headline
        : names.length > 1 && names.length < 4
          ? `${listOf([first, ...names.slice(1).map(inSentence)])} gave no result`
          : `${pluralize(items.length, 'required check')} gave no result`,
    detail: items.find((e) => e.evidenceId === reason.evidenceId)?.summary.trim() || null,
    facts: [],
  };
}

/** Counted from the evidence: a result that was set by hand is never called a check that passed. */
function readyHeadline(evidence: EvidenceRecordDTO[]): string {
  const passed = evidence.filter((e) => e.required && e.status === 'passed');
  const byHand = passed.filter((e) => e.executor === 'manual').length;
  if (byHand > 0)
    return `${byHand} of ${passed.length} required results ${byHand === 1 ? 'was' : 'were'} set to passed by hand`;
  if (passed.length === 0) return 'No required check applies to this change';
  return passed.length === 1
    ? 'The one required check passed'
    : `All ${passed.length} required checks passed`;
}

/** How far the checks looked. That they passed is in the headline, and the score is beside it. */
function reachOf(evidence: EvidenceRecordDTO[]): string | null {
  const impact = evidence.find((e) => e.category === 'impact' && e.status === 'passed');
  return impact ? asSentence(impact.title) : null;
}

/** Without an assessment the headline says why there is none. */
function unassessed(report: PullRequestReport): Reason {
  const { githubState, decision } = report.pullRequest;
  const failure = failureOf(report);
  const [headline, detail] = decision
    ? [
        'The evidence for this decision is no longer stored',
        'It was deleted after the retention period. The decision itself is kept.',
      ]
    : failure
      ? ['The analysis did not finish', failure]
      : githubState === 'open'
        ? ['No decision has been made yet', 'Run the checks to get one.']
        : [
            'There is no decision for this commit',
            `The pull request was ${githubState} before its checks had finished.`,
          ];
  return { headline, detail, facts: [], evidenceId: null, others: [] };
}

/** The evidence that closed a gate, worst first. Empty when the score alone blocks. */
export function blockingEvidence({ risk, evidence }: PullRequestReport): EvidenceRecordDTO[] {
  const closed = new Set(risk?.gates.filter((g) => !g.passed).flatMap((g) => g.evidenceIds));
  return evidence.filter((e) => closed.has(e.evidenceId)).sort(bySeverity);
}

const missingEvidence = ({ risk, evidence }: PullRequestReport) =>
  evidence.filter((e) => risk?.missingRequired.includes(e.evidenceId));

/** What stands in the way now, and what somebody accepts who overrides the decision. */
export const acceptedByOverride = (report: PullRequestReport): EvidenceRecordDTO[] => [
  ...new Set([...blockingEvidence(report), ...missingEvidence(report)]),
];

export function mainReason(report: PullRequestReport): Reason {
  const { evidence, risk } = report;
  if (!risk) return unassessed(report);

  const [first = '', ...rest] = risk.decisionReasons;
  const plain: Reason = {
    headline: withoutStop(first),
    detail: rest.join(' ') || null,
    facts: [],
    evidenceId: null,
    others: [],
  };
  switch (risk.decision) {
    case 'READY':
      return { ...plain, headline: readyHeadline(evidence), detail: reachOf(evidence) };
    case 'BLOCKED':
      return fromEvidence(blockingEvidence(report)) ?? plain;
    case 'INCOMPLETE':
      return fromMissing(missingEvidence(report)) ?? plain;
    case 'READY_WITH_WARNINGS':
      return (
        fromEvidence(
          evidence.filter(
            (e) =>
              e.status === 'warning' ||
              e.status === 'failed' ||
              (e.status === 'skipped' && e.required),
          ),
        ) ?? plain
      );
  }
}

export type NextStep =
  | { kind: 'running'; progress: RunProgress }
  | { kind: 'finished' }
  /** There is no decision and nothing is working on one. */
  | { kind: 'start'; failure: string | null }
  /** A reviewer wants something changed, so the author has to act. */
  | { kind: 'answer_review'; review: ApprovalDTO; fix: SuggestedFix | null }
  | { kind: 'apply_fix'; fix: SuggestedFix }
  | { kind: 'get_evidence'; missing: EvidenceRecordDTO[] }
  | { kind: 'rework' }
  | { kind: 'approve'; stale: ApprovalDTO | null; stillNeeded: number; fix: SuggestedFix | null }
  /** The fix stays on offer: pushing it is still possible, and makes these approvals stale. */
  | { kind: 'merge'; by: ApprovalDTO[]; fix: SuggestedFix | null };

export function nextStep(report: PullRequestReport): NextStep {
  const { pullRequest, progress, approvals, approvalState, suggestedFix: fix } = report;
  if (pullRequest.githubState !== 'open') return { kind: 'finished' };
  if (progress) return { kind: 'running', progress };
  if (approvalState.blockedBy)
    return { kind: 'answer_review', review: approvalState.blockedBy, fix };
  const approving = approvals.filter(
    (a) => !a.stale && (a.action === 'approve' || a.action === 'override_approve'),
  );
  if (approvalState.approvedForRelease) return { kind: 'merge', by: approving, fix };
  const decision = decisionOf(report);
  // A decision without its evidence cannot be worked on or overridden. It takes a new run.
  if (!decision || (!report.risk && !isReady(decision)))
    return { kind: 'start', failure: failureOf(report) };
  if (decision === 'BLOCKED') return fix ? { kind: 'apply_fix', fix } : { kind: 'rework' };
  if (decision === 'INCOMPLETE')
    return fix
      ? { kind: 'apply_fix', fix }
      : { kind: 'get_evidence', missing: missingEvidence(report) };
  return {
    kind: 'approve',
    stale: approvals.find((a) => a.stale && a.action === 'approve') ?? null,
    stillNeeded: Math.max(0, approvalState.required - approvalState.validApprovals),
    fix,
  };
}

/** Whether a reviewer can move this pull request forward right now, or somebody else has to. */
export const needsReviewer = (report: PullRequestReport) =>
  ['start', 'apply_fix', 'get_evidence', 'approve', 'rework'].includes(nextStep(report).kind);

/** The first question of a reader, answered in a few words. Null while nobody can know. */
export function mergeAnswer(report: PullRequestReport): string | null {
  const step = nextStep(report);
  switch (step.kind) {
    case 'running':
      return null;
    case 'finished':
      return report.pullRequest.githubState === 'merged' ? 'Merged' : 'Closed, not merged';
    case 'answer_review':
      // Where the checks say no as well, that is the answer. The review is the next step.
      return isReady(decisionOf(report)) ? 'Held back by a review' : 'Do not merge';
    case 'merge':
      return 'May be merged';
    case 'approve':
      return `Needs ${pluralize(step.stillNeeded, 'approval')}`;
    default:
      return decisionOf(report) === 'BLOCKED' ? 'Do not merge' : 'Do not merge yet';
  }
}

/** Evidence that names this exact part, worst result first. */
export function evidenceAbout(evidence: readonly EvidenceRecordDTO[], nodeId: string) {
  const rank = (e: EvidenceRecordDTO) =>
    e.status === 'failed' ? 0 : e.status === 'warning' ? 1 : isMissing(e.status) ? 2 : 3;
  return evidence
    .filter((e) => e.category !== 'impact' && e.relatedNodeIds.includes(nodeId))
    .sort((a, b) => rank(a) - rank(b) || a.evidenceId.localeCompare(b.evidenceId));
}
