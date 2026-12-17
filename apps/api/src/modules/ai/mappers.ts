import type { AiAnalysisDTO } from '@bifrost/shared';
import type { IAiAnalysis } from '../../db/models';

/** Map a stored AI analysis to its API representation (shared by the PR report and AI routes). */
export function toAiAnalysisDTO(doc: IAiAnalysis): AiAnalysisDTO {
  const { validation } = doc;
  return {
    id: String(doc._id),
    pullRequestId: String(doc.pullRequestId),
    headSha: doc.headSha,
    source: doc.source,
    model: doc.model ?? null,
    promptVersion: doc.promptVersion,
    decisionAtGeneration: doc.decisionAtGeneration,
    headline: doc.headline,
    summary: doc.summary,
    overallSeverity: doc.overallSeverity,
    findings: doc.findings ?? [],
    hypotheses: doc.hypotheses ?? [],
    remediationPlan: doc.remediationPlan ?? [],
    reviewerChecklist: doc.reviewerChecklist ?? [],
    unknowns: doc.unknowns ?? [],
    prSummaryMarkdown: doc.prSummaryMarkdown ?? '',
    // The stored record also says what the daily limit counts, which is nobody else's business.
    validation: {
      schemaValid: validation.schemaValid,
      demotedFindings: validation.demotedFindings,
      rejectedEvidenceIds: validation.rejectedEvidenceIds,
      notes: validation.notes,
    },
    usage: doc.usage ?? null,
    error: doc.error ?? null,
    createdAt: new Date(doc.createdAt).toISOString(),
  };
}
