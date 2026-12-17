import { canonicalJson, SEVERITY_RANK, type EvidenceStatus } from '@bifrost/shared';
import { sha256Hex } from '../../lib/crypto';
import type { EvidenceFact, ExplanationFacts } from './facts';
import { factsFor, placeText } from './modelFacts';
import { SYSTEM_PROMPT, userMessage } from './prompt';
import { dataText } from './safeText';
import { AI_OUTPUT_JSON_SCHEMA } from './schema';

/**
 * What the language model gets to read: one JSON document made of stored results.
 *
 * Source code, logs, and the description, author and branches of the pull request are not in it.
 * Every text is scrubbed and shortened on its way in, whoever wrote it. Commit ids are left out
 * too: the model has no use for them, and without them two runs with the same result have the same
 * input, so the answer of the first can be used again.
 */

export interface ModelInput {
  system: string;
  user: string;
  /** Fingerprint of everything the answer depends on, apart from the model. */
  inputHash: string;
  /** Evidence the model was shown. It cannot know what any other id stands for. */
  evidenceIds: ReadonlySet<string>;
  /** What was left out, for the reader of the explanation. */
  notes: string[];
}

const MAX_EVIDENCE = 60;
const MAX_CHARACTERS = 48_000;
const MAX_LIST = 20;

export function buildModelInput(facts: ExplanationFacts): ModelInput {
  const commits = commitWords(facts);
  const chosen = chooseEvidence(facts, commits);
  const evidenceIds = new Set(chosen.map((entry) => entry.id));
  const leftOut = leftOutOf(facts, evidenceIds);
  const user = userMessage(
    embed({ ...resultOf(facts, evidenceIds), evidence: chosen, left_out: leftOut }),
    facts.assessment.decision,
  );
  return {
    system: SYSTEM_PROMPT,
    user,
    inputHash: sha256Hex(
      canonicalJson({ system: SYSTEM_PROMPT, user, schema: AI_OUTPUT_JSON_SCHEMA }),
    ),
    evidenceIds,
    notes: leftOut.map((what) => `Not shown to the model: ${what}`),
  };
}

/** JSON in which no value can look like the tag that ends the data. */
const embed = (value: unknown): string =>
  JSON.stringify(value, null, 1).replace(
    /[<>&]/g,
    (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`,
  );

// ── The result as a whole ──────────────────────────────────────────────

function resultOf(facts: ExplanationFacts, shown: ReadonlySet<string>) {
  const { assessment } = facts;
  const ids = (all: readonly string[]) => all.filter((id) => shown.has(id));
  const covered = new Set(assessment.impactCoverage.coveredComponents);
  return {
    decision: assessment.decision,
    reasons_for_the_decision: texts(assessment.decisionReasons, 400),
    risk_score: assessment.score,
    risk_band: assessment.band,
    risk_factors: assessment.factors
      .filter((factor) => factor.applicable && factor.contribution > 0)
      .sort((a, b) => b.contribution - a.contribution)
      .map((factor) => ({
        name: dataText(factor.name, 80),
        points: factor.contribution,
        because: factor.rationale.slice(0, 5).map((reason) => dataText(reason, 240)),
      })),
    failed_gates: assessment.gates
      .filter((gate) => !gate.passed)
      .slice(0, MAX_LIST)
      .map((gate) => ({
        rule: dataText(gate.description, 200),
        result: dataText(gate.message, 300),
        evidence: ids(gate.evidenceIds),
      })),
    required_checks_without_result: ids(assessment.missingRequired),
    pull_request: {
      repository: dataText(facts.repository, 160),
      number: facts.number,
      title: dataText(facts.title, 200),
    },
    affected_components: affectedComponents(facts)
      .slice(0, MAX_LIST)
      .map((component) => ({
        name: dataText(component.name, 80),
        repository: dataText(component.repoKey, 160),
        kind: component.kind ?? 'unknown',
        has_a_passed_check: covered.has(component.nodeId),
      })),
    not_visible_to_the_checks: texts(facts.limitations, 300),
  };
}

const texts = (values: readonly string[], max: number): string[] =>
  values
    .slice(0, MAX_LIST)
    .map((value) => dataText(value, max))
    .filter(Boolean);

/** Components that the change reaches. The graph around them also holds untouched ones. */
function affectedComponents(facts: ExplanationFacts) {
  const { coveredComponents, uncoveredComponents, failedComponents } =
    facts.assessment.impactCoverage;
  const affected = new Set([...coveredComponents, ...uncoveredComponents, ...failedComponents]);
  return facts.components.filter((component) => affected.has(component.nodeId));
}

// ── Evidence ───────────────────────────────────────────────────────────

const STATUS_ORDER: Record<EvidenceStatus, number> = {
  failed: 0,
  unknown: 2,
  not_run: 2,
  warning: 3,
  skipped: 5,
  passed: 6,
};

/** Problems first, then missing proof, then what is fine: whatever is cut matters least. */
const rank = (e: EvidenceFact): number =>
  STATUS_ORDER[e.status] * 10 - (e.required ? 5 : 0) - SEVERITY_RANK[e.severity];

type EvidenceEntry = { id: string } & Record<string, unknown>;

function chooseEvidence(
  facts: ExplanationFacts,
  commits: (text: string) => string,
): EvidenceEntry[] {
  const chosen: EvidenceEntry[] = [];
  let size = 0;
  const ordered = facts.evidence
    .map((item, position) => ({ item, position }))
    .sort((a, b) => rank(a.item) - rank(b.item) || a.position - b.position);
  for (const { item } of ordered.slice(0, MAX_EVIDENCE)) {
    const entry = entryOf(item, facts, commits);
    size += JSON.stringify(entry).length;
    if (size > MAX_CHARACTERS) break;
    chosen.push(entry);
  }
  return chosen;
}

function entryOf(
  item: EvidenceFact,
  facts: ExplanationFacts,
  commits: (text: string) => string,
): EvidenceEntry {
  const head = {
    id: item.evidenceId,
    check: dataText(item.checkName, 80),
    status: item.status,
    title: dataText(item.title, 240),
    ...(item.executor === 'manual' ? { set_by_hand: true } : {}),
  };
  // What passed needs no explanation, only a mention.
  if (item.status === 'passed') return head;

  const { file, line, repoKey } = item.source ?? {};
  const related = new Set(item.relatedNodeIds);
  const affects = facts.components
    .filter((component) => related.has(component.nodeId))
    .slice(0, 5)
    .map((component) => dataText(`${component.name} (${component.repoKey})`, 200));
  const details = factsFor(item);
  return {
    ...head,
    category: item.category,
    severity: item.severity,
    required: item.required,
    summary: commits(dataText(item.summary, 700)),
    ...(file && repoKey ? { place: placeText({ repoKey, file, line }) } : {}),
    ...(affects.length > 0 ? { affects } : {}),
    ...(details ? { details } : {}),
    ...(item.reproduce ? { how_to_check: commits(howToCheck(item.reproduce)) } : {}),
  };
}

const howToCheck = ({ command, description }: NonNullable<EvidenceFact['reproduce']>): string =>
  dataText(command ? `Run \`${command}\`. ${description}` : description, 400);

/** Puts words in the place of commit ids. */
function commitWords(facts: ExplanationFacts): (text: string) => string {
  const words = new Map<string, string>();
  for (const { source } of facts.evidence) {
    if (source?.baseSha) words.set(source.baseSha.slice(0, 7), 'the base commit');
  }
  for (const sha of Object.values(facts.commits)) words.set(sha.slice(0, 7), 'the compared commit');
  words.set(facts.headSha.slice(0, 7), 'this commit');
  return (text) =>
    text.replace(/\b[0-9a-f]{7,40}\b/g, (word) => words.get(word.slice(0, 7)) ?? word);
}

function leftOutOf(facts: ExplanationFacts, shown: ReadonlySet<string>): string[] {
  const hidden = facts.evidence.filter((e) => !shown.has(e.evidenceId));
  const passed = hidden.filter((e) => e.status === 'passed').length;
  const open = hidden.length - passed;
  const { decisionReasons, gates } = facts.assessment;
  const more = (all: readonly unknown[], what: string): string[] =>
    all.length > MAX_LIST ? [`${all.length - MAX_LIST} more ${what}.`] : [];
  return [
    ...(open > 0
      ? [`${open} less urgent ${open === 1 ? 'check that did' : 'checks that did'} not pass.`]
      : []),
    ...(passed > 0 ? [`${passed} passed ${passed === 1 ? 'check' : 'checks'}.`] : []),
    ...more(decisionReasons, 'reasons for the decision'),
    ...more(
      gates.filter((gate) => !gate.passed),
      'failed gates',
    ),
    ...more(affectedComponents(facts), 'affected components'),
    ...more(facts.limitations, 'limits of the analysis'),
  ];
}
