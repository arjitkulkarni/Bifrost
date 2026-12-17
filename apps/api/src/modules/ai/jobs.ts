import { registerDeadJobHook, registerJobHandler } from '../../jobs/registry';
import { waitForTurn } from '../../jobs/serial';
import { modelText } from './safeText';
import { explainAssessment } from './service';
import { endInterim } from './store';

registerJobHandler('ai.explain', async (payload, ctx) => {
  // Two jobs for one assessment would both ask the model, and the slower one would win.
  await waitForTurn(ctx, 'ai.explain', { assessmentId: payload.assessmentId });
  return explainAssessment(payload, ctx.jobId);
});

registerDeadJobHook(async (job, error) => {
  if (job.type !== 'ai.explain' || !job.organizationId) return;
  const reason = modelText(error, 300) || 'unknown error';
  await endInterim(
    job.organizationId,
    String(job._id),
    `The language model could not be used: ${reason}`,
  );
});
