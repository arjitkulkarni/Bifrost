import type {
  AiAnalysisDTO,
  EvidenceCategory,
  EvidenceRecordDTO,
  Severity,
  ValidatedFinding,
  ValidatedHypothesis,
} from '@bifrost/shared';
import type { RiskScore } from '@bifrost/engine/risk';
import { stableId } from './ids';
import type { StoredPull } from './types';

/**
 * The written explanation of a decision. No language model is connected, so this is the
 * rule-based summary: every sentence is assembled from evidence records and cites their ids.
 * It is labelled source 'deterministic' with no model and no usage, and it only reads the
 * decision, it never influences it.
 */

const LIST = new Intl.ListFormat('en');
const SEVERITY_ORDER: Severity[] = ['info', 'low', 'medium', 'high', 'critical'];
const worst = (items: readonly Severity[]): Severity =>
  items.reduce<Severity>(
    (a, b) => (SEVERITY_ORDER.indexOf(b) > SEVERITY_ORDER.indexOf(a) ? b : a),
    'info',
  );

const REMEDY: Record<EvidenceCategory, string> = {
  api_contract:
    'Keep the old field next to the new one until every consumer has moved, or change the consumers first.',
  database_migration:
    'Make the migration undo itself exactly, and run it up and down on copies of real documents.',
  tests: 'Fix the failing cases, or update them if the new behaviour is intended.',
  typecheck: 'Fix the reported type errors.',
  build: 'Fix the error that stops the build.',
  environment:
    'Define the variable in every environment that runs this code, or declare it optional.',
  preview: 'Open the route on the preview and look at the response before merging.',
  integration: 'Run the integration suite against real dependencies and keep the result.',
  security: 'Remove the reported line and check that nothing sensitive was written already.',
  impact: 'Check the unresolved call by hand, or write the URL so that it can be read statically.',
};

const HEADLINES = {
  BLOCKED: 'Do not merge this change yet',
  INCOMPLETE: 'There is not enough evidence to decide',
  READY_WITH_WARNINGS: 'Ready to merge, with open points to read first',
  READY: 'Ready to merge',
} as const;

const verify = (e: EvidenceRecordDTO) =>
  e.reproduce?.command
    ? [`Run \`${e.reproduce.command}\` in ${e.source?.repoKey ?? 'the repository'}.`]
    : e.reproduce
      ? [e.reproduce.description]
      : [];

export function explain(
  pull: StoredPull,
  evidence: readonly EvidenceRecordDTO[],
  risk: RiskScore,
): AiAnalysisDTO {
  const problems = evidence.filter((e) => e.status === 'failed' || e.status === 'warning');
  const open = evidence.filter((e) => e.status === 'not_run' || e.status === 'unknown');
  const passed = evidence.filter((e) => e.status === 'passed' && e.executor !== 'manual');
  const claimed = evidence.filter((e) => e.status === 'passed' && e.executor === 'manual');
  const severityOf = (e: EvidenceRecordDTO) =>
    SEVERITY_ORDER.indexOf(e.severity) + (e.status === 'failed' ? 10 : 0);

  const findings = [...problems]
    .sort((a, b) => severityOf(b) - severityOf(a) || a.evidenceId.localeCompare(b.evidenceId))
    .map<ValidatedFinding>((e) => ({
      title: e.title,
      severity: e.severity,
      explanation: e.summary,
      evidenceIds: [e.evidenceId],
      // The finding restates a check result, so it is as certain as the check itself.
      confidence: 1,
      remediation: [REMEDY[e.category]],
      verificationSteps: verify(e),
      rejectedEvidenceIds: [],
    }));
  const hypotheses = open.map<ValidatedHypothesis>((e) => ({
    statement: `${e.checkName} could still change the result: ${e.summary}`,
    confidence: 0,
    howToVerify: verify(e)[0] ?? 'Run the validation again.',
    evidenceIds: [e.evidenceId],
    demotedFromFinding: false,
    unverified: true,
  }));

  const cite = (items: readonly EvidenceRecordDTO[]) => LIST.format(items.map((e) => e.evidenceId));
  const headline = HEADLINES[risk.decision];
  const summary = [
    ...risk.decisionReasons,
    passed.length > 0 ? `Passed: ${cite(passed)}.` : 'Nothing has passed so far.',
    ...(claimed.length > 0 ? [`Set to passed by hand: ${cite(claimed)}.`] : []),
  ].join(' ');
  const remediationPlan = [
    ...new Set([
      ...problems.map((e) => `${e.evidenceId}: ${REMEDY[e.category]}`),
      ...open
        .filter((e) => e.required)
        .map((e) => `${e.evidenceId}: get a result for "${e.checkName}". It is required.`),
    ]),
  ];
  const reviewerChecklist = [
    ...problems.map((e) => `Read ${e.evidenceId}: ${e.title}.`),
    ...open.map(
      (e) => `Decide whether you can go without ${e.evidenceId} (${e.checkName.toLowerCase()}).`,
    ),
    ...(risk.impactCoverage.uncoveredComponents.length > 0
      ? ['Look at the affected components that nothing validated.']
      : []),
  ].slice(0, 12);

  return {
    id: stableId(`explanation:${pull.id}:${pull.headSha}`),
    pullRequestId: pull.id,
    headSha: pull.headSha,
    source: 'deterministic',
    model: null,
    promptVersion: 'deterministic-summary@1.0.0',
    decisionAtGeneration: risk.decision,
    headline,
    summary,
    overallSeverity: worst(problems.map((e) => e.severity)),
    findings,
    hypotheses,
    remediationPlan,
    reviewerChecklist:
      reviewerChecklist.length > 0
        ? reviewerChecklist
        : ['Read the diff once. No check found a problem.'],
    unknowns: risk.unknowns,
    prSummaryMarkdown: [
      `### ${headline}`,
      '',
      `Risk score ${risk.score} (${risk.band}), decision ${risk.decision}.`,
      '',
      ...risk.decisionReasons.map((r) => `- ${r}`),
    ].join('\n'),
    validation: {
      schemaValid: true,
      demotedFindings: 0,
      rejectedEvidenceIds: [],
      notes: ['Written by fixed rules from the evidence. No language model was called.'],
    },
    usage: null,
    error: null,
    createdAt: pull.assessedAt,
  };
}
