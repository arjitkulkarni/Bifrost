/**
 * Where to send someone after they sign in.
 *
 * `?next=` is attacker-controllable (anyone can craft a login link), so only same-origin paths
 * are accepted. The value is resolved by the URL parser instead of matched by a pattern because
 * browsers normalise inputs such as "/\evil.example" and "/\t/evil.example" to another origin.
 */

export const DEFAULT_DESTINATION = '/app';

/** Returning to these after signing in would loop or land on the wrong page. */
const NOT_A_DESTINATION = new Set(['/login', '/register']);

export function safeRedirect(next: string | null | undefined): string {
  if (!next || !next.startsWith('/')) return DEFAULT_DESTINATION;
  let url: URL;
  try {
    url = new URL(next, window.location.origin);
  } catch {
    return DEFAULT_DESTINATION;
  }
  if (url.origin !== window.location.origin) return DEFAULT_DESTINATION;
  // "/.//evil.example" resolves to the path "//evil.example", which is protocol-relative again.
  if (url.pathname.startsWith('//')) return DEFAULT_DESTINATION;
  if (NOT_A_DESTINATION.has(url.pathname.replace(/\/+$/, ''))) return DEFAULT_DESTINATION;
  return url.pathname + url.search + url.hash;
}

/**
 * The section a page belongs to. Signing in changes the workspace, and the ids of the sample mean
 * nothing in a real one, so a visitor who signs in on a sample page arrives at its list.
 */
export const sectionOf = (pathname: string): string => pathname.split('/').slice(0, 3).join('/');

/** A sign-in or registration link that returns to `from` afterwards. */
export function authHref(page: '/login' | '/register', from: string): string {
  const next = safeRedirect(from);
  return next === DEFAULT_DESTINATION ? page : `${page}?next=${encodeURIComponent(next)}`;
}
