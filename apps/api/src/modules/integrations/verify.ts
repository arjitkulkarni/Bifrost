import { providers } from '../../context';
import { isAppError } from '../../lib/errors';
import { redact } from '../ai/redact';
import type { VercelAccess } from './access';

/** What a provider says about a token. Nothing here stores anything. */
export type Verdict =
  | { state: 'accepted'; account: string | null }
  /** The provider refused it. Somebody has to change the token or the settings. */
  | { state: 'refused'; reason: string }
  /** The provider could not be reached or gave another answer, which says nothing about the token. */
  | { state: 'unclear'; reason: string };

function statusOf(err: unknown): number | null {
  const details = isAppError(err) ? err.details : null;
  const status = details && typeof details === 'object' && 'status' in details && details.status;
  return typeof status === 'number' ? status : null;
}

/** The provider's own words, fit to be stored and shown: without the token and not too long. */
function reasonOf(err: unknown, token: string): string {
  const text = err instanceof Error ? err.message : String(err);
  return redact(text.split(token).join('[token]')).replace(/\s+/g, ' ').trim().slice(0, 300);
}

/**
 * Only 401 means that GitHub refused the token. It answers 403 to valid tokens too, for example
 * after too many requests or too many failed sign-ins from the same address.
 */
export async function checkGithubToken(token: string): Promise<Verdict> {
  try {
    const { login } = await providers().github(token).getAuthenticatedUser();
    return { state: 'accepted', account: login };
  } catch (err) {
    if (statusOf(err) !== 401) return { state: 'unclear', reason: reasonOf(err, token) };
    return {
      state: 'refused',
      reason:
        'GitHub does not accept this token. It may have expired, been revoked or been copied incompletely.',
    };
  }
}

/** Not a real project. Vercel answers 404 for it when the token is good and 403 when it is not. */
const PROBE = 'bifrost-connection-check';
const LOOKUPS_AT_ONCE = 5;

/**
 * Vercel has no call in the gateway that only says who a token belongs to, so the check looks up
 * the projects the settings name. That also finds a project that was renamed or deleted, or that
 * this token cannot see, before a pull request depends on it.
 */
export async function checkVercelAccess(access: VercelAccess): Promise<Verdict> {
  const { token, teamId, projects } = access;
  const gateway = providers().vercel(token, teamId);
  const ids = [...new Set(Object.values(projects))];
  const missing: string[] = [];

  const lookUp = async (id: string): Promise<Verdict | null> => {
    try {
      await gateway.getProject(id);
    } catch (err) {
      const status = statusOf(err);
      if (status === 401 || status === 403) return { state: 'refused', reason: refusal(teamId) };
      if (status !== 404) return { state: 'unclear', reason: reasonOf(err, token) };
      missing.push(id);
    }
    return null;
  };

  const queue = ids.length ? ids : [PROBE];
  for (let i = 0; i < queue.length; i += LOOKUPS_AT_ONCE) {
    const answers = await Promise.all(queue.slice(i, i + LOOKUPS_AT_ONCE).map(lookUp));
    const problem =
      answers.find((a) => a?.state === 'refused') ?? answers.find((a) => a?.state === 'unclear');
    if (problem) return problem;
  }
  if (ids.length && missing.length) return { state: 'refused', reason: notFound(missing, access) };
  return { state: 'accepted', account: teamId };
}

const refusal = (teamId: string | null) =>
  teamId
    ? `Vercel does not accept this token for the team ${teamId}. Check both: the token may have expired, or it belongs to another team.`
    : 'Vercel does not accept this token. It may have expired, or it belongs to a team whose id is missing here.';

function notFound(missing: string[], { projects, teamId }: VercelAccess): string {
  const names = missing.map((id) => {
    const repositories = Object.keys(projects).filter((key) => projects[key] === id);
    return `${id} (for ${repositories.join(', ')})`;
  });
  return `Vercel has no project ${names.join(', ')} ${
    teamId ? `in the team ${teamId}` : 'that this token can see'
  }. Check the project ids and the team.`;
}
