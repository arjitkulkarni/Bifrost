import {
  MISSING_STATUSES,
  type EvidenceDraft,
  type EvidenceStatus,
  type PlannedCheck,
  type PreviewEvidenceDetails,
  type PreviewRoute,
  type Severity,
} from '@bifrost/shared';
import { quotable } from '../ai/safeText';
import type { RouteAnswer } from './previewRequests';

/** What the smoke test of a preview deployment proves, before and after it has run. */

export const NO_DEPLOYMENT = 'No preview deployment has been reported for this commit yet.';

const severityOf = (status: EvidenceStatus, required: boolean): Severity => {
  if (status === 'failed') return 'high';
  if (status === 'warning') return 'medium';
  if (MISSING_STATUSES.has(status)) return required ? 'high' : 'low';
  return 'info';
};

const routeDetails = (
  route: PreviewRoute,
  answer?: RouteAnswer,
): PreviewEvidenceDetails['routes'][number] => ({
  path: quotable(route.path, 300),
  expectStatus: route.expectStatus,
  status: answer?.status ?? null,
  durationMs: answer?.durationMs ?? null,
  ...(answer?.missingKeys?.length ? { missingKeys: answer.missingKeys } : {}),
  ...(answer?.problem ? { error: answer.problem } : {}),
});

/** The row of a check that waits for a deployment, or that cannot send its requests. */
export function pendingPreview(
  check: PlannedCheck,
  headSha: string,
  {
    reason = NO_DEPLOYMENT,
    deployment = null,
  }: { reason?: string; deployment?: string | null } = {},
): EvidenceDraft {
  const details: PreviewEvidenceDetails = {
    deployment,
    routes: (check.previewRoutes ?? []).map((route) => routeDetails(route)),
  };
  return {
    key: check.checkId,
    category: check.category,
    checkName: check.name,
    status: 'not_run',
    severity: severityOf('not_run', check.required),
    required: check.required,
    title: `${check.name}: no request was sent`,
    summary: reason,
    executor: 'preview',
    source: { repoKey: check.repoKey, headSha },
    details: { ...details },
    relatedNodeIds: check.targetNodeIds,
    reproduce: {
      description: `Open the declared routes of ${check.repoKey} on a preview deployment of commit ${headSha.slice(0, 7)}.`,
    },
  };
}

type Verdict = Pick<
  EvidenceDraft,
  'status' | 'severity' | 'title' | 'summary' | 'details' | 'reproduce'
>;

export interface TestedPreview {
  deployment: string;
  answers: RouteAnswer[];
  /** Declared routes that were not requested, because there are too many. */
  leftOut: PreviewRoute[];
}

/** Only what the requests have shown. Everything else of the stored evidence stays as it is. */
export function judgePreview(
  check: Pick<PlannedCheck, 'name' | 'required'>,
  { deployment, answers, leftOut }: TestedPreview,
): Verdict {
  const wrong = answers.filter((answer) => answer.verdict === 'wrong');
  const open = answers.filter((answer) => answer.verdict === 'open');
  const isRequired = ({ route }: RouteAnswer) => route.required;
  const status: EvidenceStatus = wrong.some(isRequired)
    ? 'failed'
    : open.some(isRequired) || leftOut.some((route) => route.required)
      ? 'unknown'
      : wrong.length + open.length > 0
        ? 'warning'
        : 'passed';

  const good = answers.length - wrong.length - open.length;
  const problems = [...wrong, ...open];
  const details: PreviewEvidenceDetails = {
    deployment,
    routes: [
      ...answers.map((answer) => routeDetails(answer.route, answer)),
      ...leftOut.map((route) => routeDetails(route)),
    ],
  };
  const first = problems[0];
  return {
    status,
    severity: severityOf(status, check.required),
    title:
      problems.length === 0
        ? `${check.name}: ${good} of ${answers.length} routes answered as declared`
        : `${check.name}: ${problems.length} of ${answers.length} routes did not answer as declared`,
    summary: [
      problems.length === 0 ? 'Every requested route answered with the declared status.' : '',
      ...problems.slice(0, 5).map((answer) => `${nameOf(answer.route)}: ${answer.problem}`),
      problems.length > 5 ? `${problems.length - 5} more routes have a problem.` : '',
      problems.some((answer) => answer.isGuarded)
        ? 'The deployment seems to ask for a login. Allow requests without one for preview deployments, or declare the status that is expected.'
        : '',
      leftOut.length > 0
        ? `${leftOut.length} more declared routes were not requested, because one check sends at most ${answers.length} requests.`
        : '',
    ]
      .filter(Boolean)
      .join(' '),
    details: { ...details },
    reproduce: {
      description: first
        ? `Send a ${first.route.method} request for ${nameOf(first.route)} to ${deployment} and compare the answer with preview.routes in bifrost.config.json.`
        : `Request the declared routes on ${deployment}.`,
    },
  };
}

const nameOf = (route: PreviewRoute): string => quotable(route.path, 120);
