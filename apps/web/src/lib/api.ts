import type { ApiErrorBody } from '@bifrost/shared';

/**
 * The one HTTP client the web app uses to talk to the Bifröst API (`/api/v1`).
 *
 * Why it exists / key decisions:
 * - Same-origin, cookie sessions (`credentials: 'include'`). Tokens never touch JavaScript:
 *   access and refresh cookies are httpOnly. The readable `bf_csrf` cookie is echoed in the
 *   `X-Bifrost-CSRF` header on every state-changing request (double-submit CSRF).
 * - On a 401 the client performs ONE single-flight `POST /auth/refresh` (concurrent 401s share
 *   the same refresh promise) and retries the original request once. If that is refused, an
 *   'unauthorized' event is emitted; the AuthProvider listens and sends the user to sign in.
 * - Tabs take turns to refresh. The API rotates the refresh token and takes a second use of the
 *   old one for theft, so two tabs that refreshed at the same moment would both be signed out.
 * - A refresh is only attempted when there is a hint that a session exists (the CSRF cookie or a
 *   CSRF token learnt from /auth/me). Anonymous visitors therefore never spend the auth
 *   rate-limit budget on pointless refresh calls.
 * - Requests name the organisation this tab shows. Tabs share one session, and another tab can
 *   switch it; the API then answers 409 `organization_changed` instead of reading or changing the
 *   wrong organisation, and the AuthProvider asks again who is signed in.
 * - Every failure becomes an `ApiError` with the server's stable `{ code, message, details,
 *   requestId }` so UIs can show something actionable (ErrorState prints code + request id).
 */

export const API_BASE = '/api/v1';
export const CSRF_COOKIE = 'bf_csrf';
export const CSRF_HEADER = 'X-Bifrost-CSRF';
export const ORGANIZATION_HEADER = 'X-Bifrost-Organization';

const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
/** Auth endpoints whose 401 means "bad credentials", not "session expired". */
const NO_REFRESH_PATHS = ['/auth/login', '/auth/register', '/auth/refresh', '/auth/logout'];

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details: unknown;
  readonly requestId: string | null;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    details?: unknown;
    requestId?: string | null;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details;
    this.requestId = init.requestId ?? null;
  }

  get isNetworkError(): boolean {
    return this.status === 0;
  }
  get isClientError(): boolean {
    return this.status >= 400 && this.status < 500;
  }
}

export const isApiError = (e: unknown): e is ApiError => e instanceof ApiError;

export type QueryValue = string | number | boolean | null | undefined;
export type QueryParams = Record<string, QueryValue | readonly (string | number)[]>;

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  /** JSON-serialised as the request body. */
  body?: unknown;
  /** Appended as a query string; null/undefined/'' values are skipped, keys are sorted. */
  query?: QueryParams;
  headers?: Record<string, string>;
  signal?: AbortSignal;
  /** Do not try a token refresh on 401 (default: false). */
  skipRefresh?: boolean;
  /** Do not emit the global 'unauthorized' event on a final 401 (default: false). */
  silentUnauthorized?: boolean;
}

// ───────────────────────────── session events ─────────────────────────────

/** What an answer can say about the session, next to what it says about the request. */
export type SessionEvent =
  /** The session is gone. */
  | 'unauthorized'
  /** The role of the person does not allow this. It may have changed since it was last read. */
  | 'forbidden'
  /** The session has moved to another organisation than the one this tab shows. */
  | 'organization_changed';

type SessionListener = (event: SessionEvent) => void;
const sessionListeners = new Set<SessionListener>();

/** Returns an unsubscribe function. */
export function onSessionEvent(listener: SessionListener): () => void {
  sessionListeners.add(listener);
  return () => {
    sessionListeners.delete(listener);
  };
}

function emit(event: SessionEvent) {
  for (const listener of [...sessionListeners]) listener(event);
}

let activeOrganization: string | null = null;

/** The organisation that every request outside /auth is meant for, or null when signed out. */
export function setActiveOrganization(organizationId: string | null) {
  activeOrganization = organizationId;
}

// ───────────────────────────── CSRF ─────────────────────────────

let csrfFallback: string | null = null;

/**
 * Remember the CSRF token returned by /auth/me. Used only when the cookie is unreadable
 * (e.g. a browser that partitions cookies); the cookie stays the primary source.
 */
export function setCsrfToken(token: string | null) {
  csrfFallback = token;
}

export function readCookie(name: string): string | null {
  if (typeof document === 'undefined' || !document.cookie) return null;
  for (const part of document.cookie.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export function getCsrfToken(): string | null {
  return readCookie(CSRF_COOKIE) ?? csrfFallback;
}

/** True when the browser probably holds a session worth refreshing. */
function hasSessionHint(): boolean {
  return getCsrfToken() !== null;
}

// ───────────────────────────── request plumbing ─────────────────────────────

export function buildUrl(path: string, query?: QueryParams): string {
  const normalized = path.startsWith('/') ? path : `/${path}`;
  const url = `${API_BASE}${normalized}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const key of Object.keys(query).sort()) {
    const value = query[key];
    if (value === undefined || value === null || value === '') continue;
    if (Array.isArray(value)) {
      for (const v of value) params.append(key, String(v));
    } else {
      params.append(key, String(value));
    }
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

async function parseBody(res: Response): Promise<unknown> {
  if (res.status === 204 || res.status === 205) return undefined;
  const text = await res.text();
  if (!text) return undefined;
  const type = res.headers.get('content-type') ?? '';
  if (type.includes('json') || /^[[{]/.test(text.trim())) {
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return text;
    }
  }
  return text;
}

function isErrorBody(body: unknown): body is ApiErrorBody {
  if (!body || typeof body !== 'object' || !('error' in body)) return false;
  const error = (body as { error: unknown }).error;
  return !!error && typeof error === 'object' && 'message' in error;
}

const STATUS_CODES: Record<number, string> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  422: 'unprocessable',
  429: 'rate_limited',
  502: 'upstream_error',
  503: 'unavailable',
};

function toApiError(res: Response, body: unknown): ApiError {
  const headerRequestId = res.headers.get('x-request-id');
  if (isErrorBody(body)) {
    return new ApiError({
      status: res.status,
      code: body.error.code || STATUS_CODES[res.status] || 'error',
      message: body.error.message || res.statusText || 'Request failed',
      details: body.error.details,
      requestId: body.error.requestId ?? headerRequestId,
    });
  }
  return new ApiError({
    status: res.status,
    code: STATUS_CODES[res.status] ?? (res.status >= 500 ? 'server_error' : 'error'),
    message: res.statusText || `Request failed with status ${res.status}`,
    requestId: headerRequestId,
  });
}

async function send(path: string, opts: RequestOptions): Promise<Response> {
  const method = opts.method ?? 'GET';
  const headers: Record<string, string> = { Accept: 'application/json', ...opts.headers };
  let body: BodyInit | undefined;
  if (opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
    body = JSON.stringify(opts.body);
  }
  if (UNSAFE_METHODS.has(method)) {
    const csrf = getCsrfToken();
    if (csrf) headers[CSRF_HEADER] = csrf;
  }
  if (activeOrganization && !path.startsWith('/auth/')) {
    headers[ORGANIZATION_HEADER] = activeOrganization;
  }
  try {
    return await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      body,
      credentials: 'include',
      signal: opts.signal,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw unreachable();
  }
}

const unreachable = () =>
  new ApiError({
    status: 0,
    code: 'network_error',
    message: 'Could not reach the Bifröst API. Check your connection and try again.',
  });

/** unanswered: nobody could say whether the session still holds, so it has not ended. */
type Refreshed = 'renewed' | 'refused' | 'unanswered';

async function requestRefresh(): Promise<Refreshed> {
  try {
    const res = await send('/auth/refresh', { method: 'POST' });
    if (res.ok) return 'renewed';
    return res.status === 401 || res.status === 403 ? 'refused' : 'unanswered';
  } catch {
    return 'unanswered';
  }
}

/** The next tab in line sends the cookie that the one before it has just received. */
const inTurn = (task: () => Promise<Refreshed>): Promise<Refreshed> =>
  'locks' in navigator ? navigator.locks.request('bifrost-session', task) : task();

let refreshInFlight: Promise<Refreshed> | null = null;

/** Rotate the session using the refresh cookie. Concurrent callers share one request. */
function refreshSession(): Promise<Refreshed> {
  refreshInFlight ??= inTurn(requestRefresh).finally(() => {
    refreshInFlight = null;
  });
  return refreshInFlight;
}

/** Core request function. Resolves with the parsed JSON body (undefined for 204). */
export async function apiRequest<T>(path: string, opts: RequestOptions = {}): Promise<T> {
  let res = await send(path, opts);

  if (res.status === 401) {
    const refreshable =
      !opts.skipRefresh && !NO_REFRESH_PATHS.some((p) => path.startsWith(p)) && hasSessionHint();
    const refreshed = refreshable ? await refreshSession() : 'refused';
    if (refreshed === 'renewed') res = await send(path, opts);
    if (refreshed === 'unanswered') throw unreachable();
    if (res.status === 401) {
      const error = toApiError(res, await parseBody(res));
      const isAuthEndpoint = NO_REFRESH_PATHS.some((p) => path.startsWith(p));
      if (!opts.silentUnauthorized && !isAuthEndpoint) emit('unauthorized');
      throw error;
    }
  }

  const body = await parseBody(res);
  if (res.ok) return body as T;
  const error = toApiError(res, body);
  if (error.code === 'organization_changed') emit('organization_changed');
  else if (error.status === 403) emit('forbidden');
  throw error;
}

type BodylessOptions = Omit<RequestOptions, 'method' | 'body'>;

/** Typed helpers. `T` is the expected response DTO (see @bifrost/shared). */
export const api = {
  get: <T>(path: string, opts?: BodylessOptions) => apiRequest<T>(path, { ...opts, method: 'GET' }),
  post: <T>(path: string, body?: unknown, opts?: BodylessOptions) =>
    apiRequest<T>(path, { ...opts, method: 'POST', body }),
  put: <T>(path: string, body?: unknown, opts?: BodylessOptions) =>
    apiRequest<T>(path, { ...opts, method: 'PUT', body }),
  patch: <T>(path: string, body?: unknown, opts?: BodylessOptions) =>
    apiRequest<T>(path, { ...opts, method: 'PATCH', body }),
  del: <T = void>(path: string, opts?: BodylessOptions) =>
    apiRequest<T>(path, { ...opts, method: 'DELETE' }),
};

/** Human-readable message for any thrown value (ApiError, Error, string). */
export function errorMessage(error: unknown, fallback = 'Something went wrong'): string {
  if (error instanceof ApiError || error instanceof Error) return error.message || fallback;
  if (typeof error === 'string' && error) return error;
  return fallback;
}

/**
 * Field errors from a 400 validation response, keyed by the first path segment. The API sends Zod
 * issues as `details: [{ path: 'address.city', message }]`, with the path joined into one string.
 */
export function fieldErrorsOf(error: unknown): Record<string, string> {
  if (!(error instanceof ApiError)) return {};
  const out: Record<string, string> = {};
  if (!Array.isArray(error.details)) return out;
  for (const issue of error.details as Array<{ path?: unknown; message?: unknown } | null>) {
    if (typeof issue?.path !== 'string' || typeof issue.message !== 'string') continue;
    const key = issue.path.split('.')[0];
    if (key) out[key] ??= issue.message;
  }
  return out;
}
