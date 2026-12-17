/**
 * Gates and the release decision.
 *
 * Precedence: failed gate or blocking score → BLOCKED; required proof missing, or no proof at
 * all → INCOMPLETE; any warning, remaining failure or elevated score → READY_WITH_WARNINGS;
 * otherwise READY. Reasons are listed in that same order, so the first one explains the decision.
 */
import type { Decision, EvidenceForRisk, GateResult, GateRule, RiskPolicy } from '@bifrost/shared';
import { describeItems, isMissing, isProof, listSome, uniqueIds } from './evidence';
import { CATEGORY_LABELS } from './model';

export interface DecisionResult {
  decision: Decision;
  decisionReasons: string[];
}

/** Only enabled gates are evaluated and reported. */
export function evaluateGates(items: readonly EvidenceForRisk[], policy: RiskPolicy): GateResult[] {
  return policy.gates.filter((gate) => gate.enabled).map((gate) => evaluateGate(gate, items));
}

function evaluateGate(gate: GateRule, items: readonly EvidenceForRisk[]): GateResult {
  const inspected = items.filter(
    (e) => e.category === gate.category && (e.required || !gate.requiredOnly),
  );
  const missing = inspected.filter(isMissing);
  const offending = inspected.filter(
    (e) => e.status === 'failed' || (gate.when === 'failed_or_missing' && isMissing(e)),
  );
  const result = (passed: boolean, evidence: EvidenceForRisk[], message: string): GateResult => ({
    gateId: gate.id,
    description: gate.description,
    passed,
    evidenceIds: uniqueIds(evidence),
    message,
  });

  if (offending.length > 0) return result(false, offending, `${describeItems(offending)}.`);

  const subject = `${gate.requiredOnly ? 'required ' : ''}${CATEGORY_LABELS[gate.category]}`;
  if (inspected.length === 0) {
    // "passed" only means "does not block" here, and the message must not suggest more than that.
    return result(
      true,
      [],
      `There was no ${subject} evidence to inspect, so this gate does not block.`,
    );
  }
  const noneFailed =
    inspected.length === 1
      ? `The only ${subject} check did not fail.`
      : `None of the ${inspected.length} ${subject} checks failed.`;
  return result(
    true,
    inspected,
    missing.length === 0
      ? noneFailed
      : `${noneFailed} ${listSome(uniqueIds(missing))} produced no result, which this gate does not block on.`,
  );
}

export function decide(
  items: readonly EvidenceForRisk[],
  gates: readonly GateResult[],
  score: number,
  policy: RiskPolicy,
): DecisionResult {
  const failedGates = gates.filter((g) => !g.passed);
  const scoreBlocks = policy.blockAtScore !== null && score >= policy.blockAtScore;
  const scoreWarns = score >= policy.warnAtScore;

  const gated = new Set(failedGates.flatMap((g) => g.evidenceIds));
  const ungatedFailures = items.filter((e) => e.status === 'failed' && !gated.has(e.evidenceId));
  const requiredFailures = ungatedFailures.filter((e) => e.required);
  const optionalFailures = ungatedFailures.filter((e) => !e.required);
  const missingRequired = items.filter((e) => e.required && isMissing(e));
  const missingOptional = items.filter((e) => !e.required && isMissing(e));
  const warnings = items.filter((e) => e.status === 'warning');
  const passedByHand = items.filter((e) => e.status === 'passed' && e.executor === 'manual');
  // Evidence that exists but never ran proves as little as having none, so both are INCOMPLETE.
  const nothingProven = !items.some(isProof);

  const reasons = failedGates.map((g) => `Gate "${g.gateId}" blocks this change: ${g.message}`);
  const say = (condition: boolean, reason: string) => {
    if (condition) reasons.push(reason);
  };

  say(
    scoreBlocks,
    `The risk score of ${score} reaches the blocking threshold of ${policy.blockAtScore}.`,
  );
  say(
    missingRequired.length > 0,
    `Required evidence is missing, so readiness cannot be established: ${describeItems(missingRequired)}.`,
  );
  say(
    nothingProven,
    items.length === 0
      ? 'There is no evidence to assess, so nothing is known about whether this change is safe.'
      : 'No check produced a result, so nothing is known about whether this change is safe.',
  );
  say(
    requiredFailures.length > 0,
    `A required check failed without an enabled gate to block on it, so this change cannot be READY: ${describeItems(requiredFailures)}.`,
  );
  say(optionalFailures.length > 0, `An optional check failed: ${describeItems(optionalFailures)}.`);
  say(warnings.length > 0, `Warnings need a look: ${describeItems(warnings)}.`);
  say(
    scoreWarns && !scoreBlocks,
    `The risk score of ${score} reaches the warning threshold of ${policy.warnAtScore}.`,
  );

  const decision: Decision =
    failedGates.length > 0 || scoreBlocks
      ? 'BLOCKED'
      : missingRequired.length > 0 || nothingProven
        ? 'INCOMPLETE'
        : ungatedFailures.length > 0 || warnings.length > 0 || scoreWarns
          ? 'READY_WITH_WARNINGS'
          : 'READY';

  if (decision === 'READY') {
    const passed = uniqueIds(items.filter((e) => e.status === 'passed' && isProof(e)));
    reasons.push(
      `${passed.length === 1 ? '1 check ran and passed' : `${passed.length} checks ran and all passed`} ` +
        `(${listSome(passed)}) and the risk score of ${score} is below the warning threshold of ${policy.warnAtScore}.`,
    );
  }
  say(
    missingOptional.length > 0,
    `Optional checks without a result: ${describeItems(missingOptional)}.`,
  );
  say(
    passedByHand.length > 0,
    `No check stands behind what was set to passed by hand: ${listSome(uniqueIds(passedByHand))}.`,
  );
  return { decision, decisionReasons: reasons };
}
