import type { Types } from 'mongoose';
import type { AiAnalysisOutput } from '@bifrost/shared';
import {
  AiAnalysis,
  Job,
  type IAiAnalysis,
  type IJob,
  type IRiskAssessment,
} from '../src/db/models';
import { enqueue } from '../src/jobs/queue';
import type { ExplanationFacts } from '../src/modules/ai/facts';
import { idOf } from './ai.fixtures';
import { runJobsUntilIdle } from './helpers';

/** What a well-behaved model answers for the renamed field. */
export function goodAnswer(
  facts: ExplanationFacts,
  overrides: Partial<AiAnalysisOutput> = {},
): AiAnalysisOutput {
  const [detail, list] = [idOf(facts, 'contract:'), 'E-002'];
  const migration = idOf(facts, 'migration:');
  return {
    headline: 'The customer web app loses the name of every user',
    summary: `The response of \`GET /api/users/:param\` no longer has \`name\` (${detail}). acme/customer-web still reads it at \`src/components/UserCard.tsx:6\`, so people would see an empty heading.`,
    overallSeverity: 'critical',
    findings: [
      {
        title: 'acme/customer-web still reads name',
        severity: 'critical',
        explanation: `The API returns \`fullName\` instead of \`name\` (${detail}). The user card in acme/customer-web still shows \`name\`.`,
        evidenceIds: [detail, list],
        confidence: 0.95,
        remediation: [
          'Return name next to fullName until the web app has moved.',
          'Or release the web app first, with a version that reads both fields.',
        ],
        verificationSteps: ['Open a user in the web app and look at the heading.'],
      },
      {
        title: 'The migration renames stored data',
        severity: 'medium',
        explanation: `Older versions of the service look for the old name while the release runs (${migration}).`,
        evidenceIds: [migration],
        confidence: 0.7,
        remediation: ['Keep both names in the database for one release.'],
        verificationSteps: ['Run the old version against migrated data.'],
      },
    ],
    hypotheses: [
      {
        statement: 'Exports for partners could contain the same field.',
        confidence: 0.3,
        howToVerify: 'Search the code of the export for the field.',
        evidenceIds: [],
      },
    ],
    remediationPlan: ['Return both fields.', 'Move the web app to fullName.', 'Remove name.'],
    reviewerChecklist: ['Does anybody outside these two repositories read the field?'],
    unknowns: ['No test result belongs to this analysis.'],
    prSummaryMarkdown: `### The web app loses a field\n\n- \`name\` is gone from the response (${detail})`,
    ...overrides,
  };
}

/** Queues an explanation like the pipeline does, and runs it. */
export async function explain(
  assessment: Pick<IRiskAssessment, '_id' | 'organizationId'>,
  force = false,
): Promise<IJob> {
  const job = await enqueue(
    'ai.explain',
    { assessmentId: String(assessment._id), ...(force ? { force } : {}) },
    { organizationId: String(assessment.organizationId) },
  );
  await runJobsUntilIdle();
  return (await Job.findById(job!._id).lean<IJob>())!;
}

export const explanations = (
  assessment: Pick<IRiskAssessment, 'organizationId'>,
): Promise<IAiAnalysis[]> =>
  AiAnalysis.find({ organizationId: assessment.organizationId })
    .sort({ createdAt: 1, _id: 1 })
    .lean<IAiAnalysis[]>()
    .exec();

export const explanationOf = async (job: IJob): Promise<IAiAnalysis> => {
  const { explanationId } = job.result as { explanationId: string | Types.ObjectId };
  return (await AiAnalysis.findById(explanationId).lean<IAiAnalysis>())!;
};
