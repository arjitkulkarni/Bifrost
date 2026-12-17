import { registerDeadJobHook, registerJobHandler } from '../../jobs/registry';
import { waitForTurn } from '../../jobs/serial';
import { syncProjectGraph } from '../graph/sync';
import { analysePullRequest } from './analyse';
import { assessRun } from './assess';
import { handleDeadJob } from './deadJobs';
import { dispatchRun } from './dispatch';
import { ingestRun, pollRun } from './poll';
import { checkPreview } from './preview';

/** Connects the steps of the pipeline with the job queue. Imported once, by jobs/handlers.ts. */

registerJobHandler('pr.analyse', analysePullRequest);
registerJobHandler('validation.dispatch', ({ validationRunId }, ctx) =>
  dispatchRun(validationRunId, ctx),
);
registerJobHandler('validation.poll', ({ validationRunId }, ctx) => pollRun(validationRunId, ctx));
registerJobHandler('validation.ingest', ({ validationRunId }, ctx) =>
  ingestRun(validationRunId, ctx),
);
registerJobHandler('preview.check', checkPreview);
registerJobHandler('risk.assess', ({ validationRunId }, ctx) => assessRun(validationRunId, ctx));
registerJobHandler('graph.sync', async ({ projectId }, ctx) => {
  await waitForTurn(ctx, 'graph.sync', { projectId });
  return syncProjectGraph(projectId);
});
registerDeadJobHook(handleDeadJob);
