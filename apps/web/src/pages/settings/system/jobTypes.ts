/** The kinds of background work in words, with the page that shows what they work on. */

const PULL_REQUESTS = { to: '/app/pull-requests', label: 'pull requests' };
const INTEGRATIONS = { to: '/app/settings?tab=integrations', label: 'integrations' };
const WEBHOOKS = { to: '/app/automations', label: 'webhooks' };
const PROJECTS = { to: '/app/projects', label: 'projects' };

/** The names are those of apps/api/src/jobs/types.ts. */
export const JOB_TYPES: Record<string, { label: string; page: { to: string; label: string } }> = {
  'pr.analyse': { label: 'Analysing a change', page: PULL_REQUESTS },
  'validation.dispatch': { label: 'Starting the checks of a change', page: PULL_REQUESTS },
  'validation.poll': { label: 'Waiting for the checks of a change', page: PULL_REQUESTS },
  'validation.ingest': { label: 'Reading the results of the checks', page: PULL_REQUESTS },
  'preview.check': { label: 'Trying out a preview deployment', page: PULL_REQUESTS },
  'risk.assess': { label: 'Calculating a decision', page: PULL_REQUESTS },
  'ai.explain': { label: 'Writing an explanation', page: INTEGRATIONS },
  'github.publish': { label: 'Reporting a decision to GitHub', page: INTEGRATIONS },
  'outbound.deliver': { label: 'Delivering an event to a webhook', page: WEBHOOKS },
  'graph.sync': { label: 'Reading the repositories of a project', page: PROJECTS },
};

/** A kind that is newer than this page is shown by its own name. */
export const jobType = (type: string) => JOB_TYPES[type] ?? { label: type, page: null };
