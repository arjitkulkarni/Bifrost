import type { PreviewRoute } from '@bifrost/shared';
import {
  SafeRequestError,
  UnsafeUrlError,
  safeRequest,
  type SafeResponse,
} from '../../lib/safeHttp';
import { mapLimited } from '../../providers/source/mapLimited';
import { quotable } from '../ai/safeText';
import { reasonOf, sentence } from './failures';

/**
 * Sends the requests of a smoke test. Path and address were written by the pull request and by
 * whoever reported the deployment, so neither can make this server talk to anything else.
 */

const TIMEOUT_MS = 10_000;
const MAX_BYTES = 256 * 1024;
const PARALLEL_REQUESTS = 4;
const MAX_LISTED_KEYS = 20;

export interface RouteAnswer {
  route: PreviewRoute;
  /** `open` means that nothing is proven, neither that the route works nor that it is broken. */
  verdict: 'right' | 'wrong' | 'open';
  status: number | null;
  durationMs: number | null;
  missingKeys?: string[];
  /** One or more sentences. */
  problem?: string;
  /** The answer looks like a login page in front of the deployment. */
  isGuarded?: boolean;
}

/** The address of the deployment itself is not a public web address, so nothing may be sent. */
export class UnusableDeployment extends Error {}

/** The part of the address that stays the same for every route. */
export function originOf(deploymentUrl: string): string {
  const url = URL.canParse(deploymentUrl) ? new URL(deploymentUrl) : null;
  if (url && (url.protocol === 'https:' || url.protocol === 'http:')) return url.origin;
  throw new UnusableDeployment('The reported address of the deployment is not a web address.');
}

export const requestRoutes = (
  origin: string,
  routes: readonly PreviewRoute[],
): Promise<RouteAnswer[]> =>
  mapLimited(routes, PARALLEL_REQUESTS, (route) => requestRoute(origin, route));

async function requestRoute(origin: string, route: PreviewRoute): Promise<RouteAnswer> {
  const unanswered = { route, status: null, durationMs: null };
  // Joined as text and then compared: "//other.example" or "\\other.example" must stay a path.
  const address = `${origin}${route.path}`;
  if (!URL.canParse(address) || new URL(address).origin !== origin) {
    return { ...unanswered, verdict: 'open', problem: 'The declared path is not valid.' };
  }
  try {
    const answer = await safeRequest({
      url: address,
      method: route.method,
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_BYTES,
    });
    const { status, durationMs } = answer;
    return { route, status, durationMs, ...judgeAnswer(route, answer) };
  } catch (err) {
    if (err instanceof UnsafeUrlError) throw new UnusableDeployment(sentence(reasonOf(err)));
    if (!(err instanceof SafeRequestError)) throw err;
    return { ...unanswered, verdict: 'open', problem: sentence(reasonOf(err)) };
  }
}

function judgeAnswer(
  route: PreviewRoute,
  { status, body, truncated, headers }: SafeResponse,
): Pick<RouteAnswer, 'verdict' | 'missingKeys' | 'problem' | 'isGuarded'> {
  if (status !== route.expectStatus) {
    return {
      verdict: 'wrong',
      problem: `Status ${route.expectStatus} was expected and the answer was ${status}.`,
      isGuarded: status === 401 || status === 403 || isLogin(status, headers.location),
    };
  }
  const keys = route.expectJsonKeys;
  if (keys.length === 0) return { verdict: 'right' };
  if (route.method === 'HEAD') {
    return {
      verdict: 'open',
      problem:
        'The answer to a HEAD request has no content, so the declared keys cannot be checked. Declare the route with GET.',
    };
  }
  if (truncated) {
    return {
      verdict: 'open',
      problem: `The answer is larger than ${MAX_BYTES / 1024} KB, so the declared keys could not be checked.`,
    };
  }
  let content: unknown;
  try {
    content = JSON.parse(body);
  } catch {
    return { verdict: 'wrong', problem: 'The answer is not JSON, but JSON keys are declared.' };
  }
  const missing = keys.filter((key) => !hasKey(content, key)).map((key) => quotable(key, 200));
  if (missing.length === 0) return { verdict: 'right' };
  return {
    verdict: 'wrong',
    missingKeys: missing.slice(0, MAX_LISTED_KEYS),
    problem: `The answer has no ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more declared keys` : ''}.`,
  };
}

/** A redirect to a page that asks who is there. */
const isLogin = (status: number, location = ''): boolean =>
  status >= 300 && status < 400 && /login|sign-?in|sso|auth/i.test(location);

/** "user.email" → content.user.email. Only keys of the content itself count, not inherited ones. */
function hasKey(content: unknown, path: string): boolean {
  let value = content;
  for (const key of path.split('.')) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return false;
    value = (value as Record<string, unknown>)[key];
  }
  return true;
}
