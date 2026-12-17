import { z } from 'zod';
import { canonicalJson, riskPolicySchema, type RiskPolicy } from '@bifrost/shared';

/**
 * Checks and compares risk policies. Gates are shown by their id in reports and overrides, so two
 * with the same id could not be told apart.
 */

const MAX_GATES = 50;
const MAX_TEXT = 500;

const policyBodySchema = z.object({
  policy: riskPolicySchema.superRefine(({ gates }, ctx) => {
    const report = (path: (string | number)[], message: string) =>
      ctx.addIssue({ code: 'custom', path, message });
    if (gates.length > MAX_GATES) report(['gates'], `at most ${MAX_GATES} gates`);
    gates.forEach(({ id, description }, i) => {
      if (gates.findIndex((gate) => gate.id === id) !== i) {
        report(['gates', i, 'id'], `the gate "${id.slice(0, 100)}" appears twice`);
      }
      if (id.length > MAX_TEXT || description.length > MAX_TEXT) {
        report(['gates', i], `at most ${MAX_TEXT} characters`);
      }
    });
  }),
});

/** Throws a ZodError, which the client gets as a 400 with the path of each problem. */
export const parsePolicy = (policy: unknown): RiskPolicy =>
  policyBodySchema.parse({ policy }).policy;

/** Names of the parts that differ. The version is given by the server and says nothing new. */
export function changedParts(before: RiskPolicy, after: RiskPolicy): string[] {
  const parts = Object.keys(after).filter((key) => key !== 'version') as (keyof RiskPolicy)[];
  return parts.filter((key) => canonicalJson(before[key]) !== canonicalJson(after[key]));
}

/** Assessments refer to the policy they were made with, so every change gets its own number. */
export function nextVersion(current: string): string {
  return `policy@${Number(/@(\d+)$/.exec(current)?.[1] ?? 1) + 1}`;
}
