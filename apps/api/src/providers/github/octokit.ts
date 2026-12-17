/**
 * Octokit construction shared by the GitHub gateway and the GitHub source provider.
 *
 * Why a shared factory: every GitHub call Bifröst makes must behave the same way under
 * pressure — identify itself, time out instead of hanging a serverless invocation, retry the
 * transient failures GitHub documents (502/503/504 and secondary rate limits), and surface
 * failures as `upstreamError('github', ...)` without ever echoing a token.
 *
 * Design decisions:
 * - Retries live in an Octokit `request` hook, so paginated calls and every endpoint get the
 *   same policy without per-call wrappers.
 * - The request timeout is applied by wrapping `fetch` with a per-call `AbortSignal.timeout`
 *   (Octokit v22 is fetch-based and has no timeout option of its own).
 * - Waits are bounded (`maxWaitMs`): a rate-limit reset further away than that is not slept
 *   through; the error propagates and the job queue retries later with its own backoff.
 * - `fetch` and `sleep` are injectable so tests exercise the real Octokit with no network.
 */
import { Octokit } from '@octokit/rest';
import { AppError, upstreamError } from '../../lib/errors';
import { logger } from '../../lib/logger';

export const GITHUB_USER_AGENT = 'bifrost-integration-assurance';
export const DEFAULT_GITHUB_TIMEOUT_MS = 20_000;

export interface OctokitFactoryOptions {
  token: string;
  /** Replacement fetch (tests). Defaults to the global fetch. */
  fetch?: typeof fetch;
  /** Per-request timeout in milliseconds (default 20 s). */
  timeoutMs?: number;
  /** Retries after the first attempt for retryable failures (default 3). */
  maxRetries?: number;
  /** Base delay for exponential backoff (default 500 ms). */
  baseDelayMs?: number;
  /** Longest single wait honoured for retry-after / rate-limit reset (default 30 s). */
  maxWaitMs?: number;
  /** Replacement sleep (tests). */
  sleep?: (ms: number) => Promise<void>;
  baseUrl?: string;
}

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** HTTP status of an Octokit RequestError (or anything shaped like one). */
export function githubStatusOf(err: unknown): number | null {
  if (typeof err === 'object' && err !== null && 'status' in err) {
    const status = (err as { status?: unknown }).status;
    if (typeof status === 'number') return status;
  }
  return null;
}

function headersOf(err: unknown): Record<string, string | undefined> {
  if (typeof err !== 'object' || err === null || !('response' in err)) return {};
  const response = (err as { response?: { headers?: unknown } }).response;
  const headers = response?.headers;
  if (!headers || typeof headers !== 'object') return {};
  const out: Record<string, string | undefined> = {};
  for (const [k, v] of Object.entries(headers as Record<string, unknown>)) {
    if (v !== undefined && v !== null) out[k.toLowerCase()] = String(v);
  }
  return out;
}

function messageOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/**
 * Decide whether (and how long) to wait before retrying a failed GitHub request.
 * Returns null when the failure is not retryable or the required wait is too long.
 */
export function githubRetryDelayMs(
  err: unknown,
  attempt: number,
  opts: { baseDelayMs: number; maxWaitMs: number; now?: number },
): number | null {
  const status = githubStatusOf(err);
  const backoff = Math.min(opts.maxWaitMs, opts.baseDelayMs * 2 ** attempt);
  if (status === 502 || status === 503 || status === 504) return backoff;
  if (status !== 403 && status !== 429) return null;

  const headers = headersOf(err);
  const retryAfter = headers['retry-after'];
  if (retryAfter !== undefined) {
    const seconds = Number(retryAfter);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    const ms = seconds * 1000;
    return ms <= opts.maxWaitMs ? ms : null;
  }
  if (headers['x-ratelimit-remaining'] === '0' && headers['x-ratelimit-reset']) {
    const resetMs = Number(headers['x-ratelimit-reset']) * 1000;
    if (!Number.isFinite(resetMs)) return null;
    const ms = Math.max(0, resetMs - (opts.now ?? Date.now())) + 1000;
    return ms <= opts.maxWaitMs ? ms : null;
  }
  // 429 without guidance, or a secondary rate limit that names itself: GitHub asks clients to
  // wait at least a minute — only honour it when the cap allows.
  if (status === 429) return backoff;
  if (/secondary rate limit/i.test(messageOf(err))) return 60_000 <= opts.maxWaitMs ? 60_000 : null;
  return null;
}

const TOKEN_PATTERNS: RegExp[] = [
  /gh[pousr]_[A-Za-z0-9_]{10,}/g,
  /github_pat_[A-Za-z0-9_]{10,}/g,
  /(bearer|token)\s+[A-Za-z0-9._~+/=-]{8,}/gi,
];

/** Remove anything token-shaped (and the literal token, when known) from a message. */
export function scrubGitHubMessage(message: string, token?: string | null): string {
  let out = message;
  if (token && token.length >= 4) out = out.split(token).join('[redacted]');
  for (const pattern of TOKEN_PATTERNS) out = out.replace(pattern, '[redacted]');
  return out;
}

/** Map any failure from Octokit to a 502 AppError that is safe to show and log. */
export function toGitHubError(err: unknown, action: string, token?: string | null): AppError {
  if (err instanceof AppError) return err;
  const status = githubStatusOf(err);
  const raw = messageOf(err).split('\n')[0] ?? '';
  const message = scrubGitHubMessage(raw, token).slice(0, 300) || 'request failed';
  const statusPart = status ? ` (HTTP ${status})` : '';
  return upstreamError('github', `${action} failed${statusPart}: ${message}`, { status });
}

/** Wrap fetch so each request carries its own timeout signal (combined with any caller signal). */
function timeoutFetch(base: typeof fetch, timeoutMs: number): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const timeout = AbortSignal.timeout(timeoutMs);
    const signal = init?.signal ? AbortSignal.any([init.signal, timeout]) : timeout;
    return base(input, { ...init, signal });
  }) as typeof fetch;
}

/** Build an Octokit client for one token with Bifröst's timeout and retry policy. */
export function createOctokit(options: OctokitFactoryOptions): Octokit {
  const baseFetch =
    options.fetch ?? ((...args: Parameters<typeof fetch>) => globalThis.fetch(...args));
  const maxRetries = options.maxRetries ?? 3;
  const baseDelayMs = options.baseDelayMs ?? 500;
  const maxWaitMs = options.maxWaitMs ?? 30_000;
  const sleep = options.sleep ?? defaultSleep;

  const octokit = new Octokit({
    auth: options.token,
    userAgent: GITHUB_USER_AGENT,
    baseUrl: options.baseUrl,
    request: { fetch: timeoutFetch(baseFetch, options.timeoutMs ?? DEFAULT_GITHUB_TIMEOUT_MS) },
    log: {
      debug: () => undefined,
      info: () => undefined,
      warn: (message: string) =>
        logger.warn({ provider: 'github' }, scrubGitHubMessage(message, options.token)),
      error: (message: string) =>
        logger.error({ provider: 'github' }, scrubGitHubMessage(message, options.token)),
    },
  });

  octokit.hook.wrap('request', async (request, requestOptions) => {
    for (let attempt = 0; ; attempt++) {
      try {
        return await request(requestOptions);
      } catch (err) {
        const delay =
          attempt < maxRetries
            ? githubRetryDelayMs(err, attempt, { baseDelayMs, maxWaitMs })
            : null;
        if (delay === null) throw err;
        logger.debug(
          { provider: 'github', status: githubStatusOf(err), attempt: attempt + 1, delayMs: delay },
          'retrying GitHub request',
        );
        await sleep(delay);
      }
    }
  });

  return octokit;
}

/** Normalise binary response data (ArrayBuffer, Buffer, typed array) to a Uint8Array. */
export function toBytes(data: unknown): Uint8Array | null {
  if (data instanceof Uint8Array) return data;
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data))
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  return null;
}
