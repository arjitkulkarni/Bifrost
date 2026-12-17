import {
  aiAnalysisOutputSchema,
  SEVERITY_RANK,
  type AiAnalysisDTO,
  type Severity,
  type ValidatedFinding,
  type ValidatedHypothesis,
} from '@bifrost/shared';
import { AnswerReader, answerSchema, type Answer } from './answer';
import { isReadable } from './claims';
import { overallSeverityOf, type ExplanationTexts } from './explain';
import type { EvidenceFact, ExplanationFacts } from './facts';
import type { ModelInput } from './modelInput';
import { modelText } from './safeText';

/**
 * Turns the answer of the model into an explanation that can be shown, or turns it down.
 *
 * Nothing the model says is taken on trust. Its texts were made from texts that other people wrote,
 * so they are cleaned like those. Evidence ids have to exist, and severities come from the evidence.
 * If headline, summary or Markdown state another decision than the stored one, the model has
 * misunderstood the result or was led astray, and none of its answer is used.
 */

type Validation = AiAnalysisDTO['validation'];

export type Verdict =
  | { isUsable: true; texts: ExplanationTexts; validation: Validation }
  | { isUsable: false; reason: string; validation: Validation };

const MAX_FINDINGS = 15;
const MAX_HYPOTHESES = 10;
const CHECK_IT_FIRST = 'No evidence shows this. Check it in the code before you act on it.';

export function checkAnswer(
  output: unknown,
  facts: ExplanationFacts,
  input: Pick<ModelInput, 'user' | 'evidenceIds'>,
  builtIn: ExplanationTexts,
): Verdict {
  if (output === null || output === undefined) {
    return turnedDown('The answer of the model was not valid JSON, so it was not used.', false);
  }
  const { data: answer } = answerSchema.safeParse(output);
  if (!answer) {
    return turnedDown(
      'The answer of the model did not have the agreed form, so it was not used.',
      false,
    );
  }

  const { decision } = facts.assessment;
  const reader = new AnswerReader(decision, facts.evidence, input);
  const headline = reader.label(answer.headline, 200);
  const summary = reader.text(answer.summary, 3_000);
  const prSummaryMarkdown = reader.markdown(answer.prSummaryMarkdown, 6_000);
  if (!headline || !summary) {
    return turnedDown('The model sent no headline or no summary, so its answer was not used.');
  }
  if (![headline, summary, prSummaryMarkdown].every(isReadable)) {
    return turnedDown(
      'The model did not answer in English, so its answer could not be checked and was not used.',
    );
  }
  const misled =
    (reader.contradicts(headline, true) && 'headline') ||
    (reader.contradicts(summary) && 'summary') ||
    (reader.contradicts(prSummaryMarkdown) && 'Markdown summary');
  if (misled) {
    return turnedDown(
      `The answer of the model was not used, because its ${misled} said something else than the decision ${decision}.`,
    );
  }

  const notes: string[] = [];
  /** Texts that stand on their own are replaced one by one. */
  const orBuiltIn = <T extends string | string[]>(what: string, own: T, other: T): T => {
    const isFalse = typeof own === 'string' && reader.inventsSuccess(own);
    if (own.length > 0 && !isFalse) return own;
    if (other.length === 0) return own;
    notes.push(
      isFalse
        ? `The ${what} of the model called a check passed that has not passed, so it is the built-in one.`
        : `The model sent no ${what}, so it is the built-in one.`,
    );
    return other;
  };

  const { findings, demoted } = findingsOf(answer, reader, facts.evidence, builtIn);
  const hypotheses = [...demoted, ...hypothesesOf(answer, reader)];
  const added = addWhatIsMissing(findings, hypotheses, facts, builtIn);
  if (added.length > 0) {
    notes.push(
      `Added from the built-in explanation, because the model left it out: ${added.join(', ')}.`,
    );
  }

  const texts: ExplanationTexts = {
    headline: orBuiltIn('headline', headline, builtIn.headline),
    summary: orBuiltIn('summary', summary, builtIn.summary),
    overallSeverity: overallSeverityOf(facts),
    findings: reader.first(
      distinctBy(findings, (f) => f.evidenceIds.join() + f.title),
      MAX_FINDINGS,
    ),
    hypotheses: reader.first(
      distinctBy(hypotheses, (h) => h.statement),
      MAX_HYPOTHESES,
    ),
    remediationPlan: orBuiltIn(
      'plan',
      reader.entries(answer.remediationPlan, 12, 500),
      builtIn.remediationPlan,
    ),
    reviewerChecklist: orBuiltIn(
      'checklist',
      reader.entries(answer.reviewerChecklist, 12, 300),
      builtIn.reviewerChecklist,
    ),
    unknowns: orBuiltIn(
      'list of open questions',
      reader.entries(answer.unknowns, 12, 500),
      builtIn.unknowns,
    ),
    prSummaryMarkdown: orBuiltIn('Markdown summary', prSummaryMarkdown, builtIn.prSummaryMarkdown),
  };
  if (answer.overallSeverity !== texts.overallSeverity) {
    notes.push(
      `The severity is that of the evidence (${texts.overallSeverity}). The model had called it ${answer.overallSeverity}.`,
    );
  }
  if (!aiAnalysisOutputSchema.safeParse(texts).success) {
    return turnedDown('The answer of the model could not be brought into the agreed form.', false);
  }
  return {
    isUsable: true,
    texts,
    validation: {
      schemaValid: true,
      demotedFindings: demoted.length,
      rejectedEvidenceIds: [...reader.rejectedIds].slice(0, 50),
      notes: [...demotionNote(demoted.length), ...reader.notes(), ...notes],
    },
  };
}

const turnedDown = (reason: string, schemaValid = true): Verdict => ({
  isUsable: false,
  reason,
  validation: { schemaValid, demotedFindings: 0, rejectedEvidenceIds: [], notes: [reason] },
});

const demotionNote = (count: number): string[] =>
  count > 0
    ? [
        `${count} ${count === 1 ? 'finding' : 'findings'} of the model named no existing evidence and ${count === 1 ? 'is' : 'are'} listed as ${count === 1 ? 'a hypothesis' : 'hypotheses'}.`,
      ]
    : [];

const distinctBy = <T>(items: readonly T[], keyOf: (item: T) => string): T[] => [
  ...new Map(items.map((item) => [keyOf(item), item])).values(),
];

const share = (n: number): number => (Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0);

function findingsOf(
  answer: Answer,
  reader: AnswerReader,
  evidence: readonly EvidenceFact[],
  builtIn: ExplanationTexts,
): { findings: ValidatedFinding[]; demoted: ValidatedHypothesis[] } {
  const findings: ValidatedFinding[] = [];
  const demoted: ValidatedHypothesis[] = [];
  for (const raw of reader.first(answer.findings, 50)) {
    const title = reader.label(raw.title, 200);
    const explanation = reader.text(raw.explanation, 2_000);
    const { known, unknown } = reader.ids(raw.evidenceIds);
    if (!title || !explanation) {
      reader.skipEmpty();
      continue;
    }
    if (!reader.accepts(title, explanation)) {
      // The problem is real even when its description is not, so the built-in one takes its place.
      findings.push(
        ...builtIn.findings.filter((f) => f.evidenceIds.some((id) => known.includes(id))),
      );
      continue;
    }
    const verificationSteps = reader.entries(raw.verificationSteps, 10, 500);
    if (known.length === 0) {
      demoted.push({
        statement: modelText(`${title}: ${explanation}`, 1_000),
        confidence: Math.min(0.5, share(raw.confidence)),
        howToVerify: verificationSteps[0] ?? CHECK_IT_FIRST,
        evidenceIds: [],
        demotedFromFinding: true,
        unverified: true,
      });
      continue;
    }
    findings.push({
      title,
      severity: severityOf(known, evidence),
      explanation,
      evidenceIds: known,
      confidence: share(raw.confidence),
      remediation: reader.entries(raw.remediation, 10, 500, true),
      verificationSteps,
      rejectedEvidenceIds: unknown,
    });
  }
  return { findings, demoted };
}

/** A finding weighs as much as the worst open problem it rests on, whatever the model thinks. */
const severityOf = (ids: readonly string[], evidence: readonly EvidenceFact[]): Severity =>
  evidence
    .filter((e) => ids.includes(e.evidenceId) && e.status !== 'passed')
    .reduce<Severity>(
      (worst, e) => (SEVERITY_RANK[e.severity] > SEVERITY_RANK[worst] ? e.severity : worst),
      'info',
    );

function hypothesesOf(answer: Answer, reader: AnswerReader): ValidatedHypothesis[] {
  return reader.first(answer.hypotheses, 50).flatMap((raw) => {
    const statement = reader.text(raw.statement, 1_000);
    const howToVerify = reader.text(raw.howToVerify, 1_000) || CHECK_IT_FIRST;
    if (!statement || !reader.accepts(statement, howToVerify)) return [];
    return [
      {
        statement,
        confidence: share(raw.confidence),
        howToVerify,
        evidenceIds: reader.ids(raw.evidenceIds).known,
        demotedFromFinding: false,
        unverified: true as const,
      },
    ];
  });
}

/**
 * An explanation must not be silent about what decided the result. A model can forget it, and a
 * title can have asked it to. Returns the ids that were added.
 */
function addWhatIsMissing(
  findings: ValidatedFinding[],
  hypotheses: ValidatedHypothesis[],
  { evidence, assessment }: ExplanationFacts,
  builtIn: ExplanationTexts,
): string[] {
  const decisive = new Set([
    ...evidence.filter((e) => e.status === 'failed').map((e) => e.evidenceId),
    ...assessment.gates.filter((gate) => !gate.passed).flatMap((gate) => gate.evidenceIds),
    ...assessment.missingRequired,
  ]);
  const told = new Set([...findings, ...hypotheses].flatMap((item) => item.evidenceIds));
  const untold = (item: { evidenceIds: readonly string[] }) =>
    item.evidenceIds.filter((id) => decisive.has(id) && !told.has(id));

  const added: string[] = [];
  const newFindings = builtIn.findings.filter((finding) => {
    const ids = untold(finding);
    added.push(...ids);
    // The built-in finding knows which evidence has one cause. If the model explained a part of
    // it, the rest belongs to the same explanation.
    const same = findings.find((f) => f.evidenceIds.some((id) => finding.evidenceIds.includes(id)));
    if (same && ids.length > 0) {
      same.evidenceIds = [...same.evidenceIds, ...ids].slice(0, 20);
      same.severity = severityOf(same.evidenceIds, evidence);
    }
    return ids.length > 0 && !same;
  });
  const newHypotheses = builtIn.hypotheses.filter((hypothesis) => {
    const ids = untold(hypothesis);
    added.push(...ids);
    return ids.length > 0;
  });
  findings.unshift(...newFindings);
  hypotheses.unshift(...newHypotheses);
  return added;
}
