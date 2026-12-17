import { z } from 'zod';
import { DECISIONS, SEVERITIES } from './enums';

/**
 * Contract for the AI explanation layer (Grok via the xAI Responses API).
 *
 * The model receives structured evidence only — never credentials, never raw secrets,
 * never unrestricted source code. Its output must match `aiAnalysisOutputSchema`.
 * After validation, any finding that cites no existing evidence id is moved to
 * `hypotheses` and flagged unverified. The AI never sets or changes the decision.
 */

export const AI_PROMPT_VERSION = 'integration-analysis@1.0.0';

export const aiFindingSchema = z.object({
  title: z.string().min(1).max(200),
  severity: z.enum(SEVERITIES),
  explanation: z.string().min(1).max(2000),
  evidenceIds: z.array(z.string().regex(/^E-\d{3,}$/)).max(20),
  confidence: z.number().min(0).max(1),
  remediation: z.array(z.string().max(500)).max(10),
  verificationSteps: z.array(z.string().max(500)).max(10),
});
export type AiFinding = z.infer<typeof aiFindingSchema>;

export const aiHypothesisSchema = z.object({
  statement: z.string().min(1).max(1000),
  confidence: z.number().min(0).max(1),
  howToVerify: z.string().min(1).max(1000),
  evidenceIds: z.array(z.string()).max(20),
});
export type AiHypothesis = z.infer<typeof aiHypothesisSchema>;

/** What the model must return. Kept to JSON-Schema features xAI enforces in strict mode. */
export const aiAnalysisOutputSchema = z.object({
  headline: z.string().min(1).max(200),
  summary: z.string().min(1).max(3000),
  overallSeverity: z.enum(SEVERITIES),
  findings: z.array(aiFindingSchema).max(15),
  hypotheses: z.array(aiHypothesisSchema).max(10),
  remediationPlan: z.array(z.string().max(500)).max(12),
  reviewerChecklist: z.array(z.string().max(300)).max(12),
  unknowns: z.array(z.string().max(500)).max(12),
  /** Reviewer-friendly PR summary in GitHub-flavoured markdown (no raw HTML). */
  prSummaryMarkdown: z.string().max(6000),
});
export type AiAnalysisOutput = z.infer<typeof aiAnalysisOutputSchema>;

/** A finding after server-side validation. */
export interface ValidatedFinding extends AiFinding {
  /** Evidence ids the model cited that do not exist were removed and listed here. */
  rejectedEvidenceIds: string[];
}

export interface ValidatedHypothesis extends AiHypothesis {
  /** True when this was demoted from a finding because it cited no valid evidence. */
  demotedFromFinding: boolean;
  unverified: true;
}

export interface AiAnalysisDTO {
  id: string;
  pullRequestId: string;
  headSha: string;
  /** "grok" when produced by the model, "deterministic" when the fallback summariser ran. */
  source: 'grok' | 'deterministic';
  model: string | null;
  promptVersion: string;
  decisionAtGeneration: (typeof DECISIONS)[number];
  headline: string;
  summary: string;
  overallSeverity: (typeof SEVERITIES)[number];
  findings: ValidatedFinding[];
  hypotheses: ValidatedHypothesis[];
  remediationPlan: string[];
  reviewerChecklist: string[];
  unknowns: string[];
  prSummaryMarkdown: string;
  validation: {
    schemaValid: boolean;
    demotedFindings: number;
    rejectedEvidenceIds: string[];
    notes: string[];
  };
  usage: {
    inputTokens: number;
    outputTokens: number;
    reasoningTokens: number;
    cachedInputTokens: number;
    estimatedCostUsd: number;
    latencyMs: number;
    attempts: number;
  } | null;
  error: string | null;
  createdAt: string;
}
