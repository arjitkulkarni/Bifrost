import { providers } from '../context';
import { UnsafeUrlError, parseWebUrl, resolveWebUrl } from './publicAddress';

/**
 * Outbound HTTP to addresses that people or repositories supply: webhook receivers and preview
 * deployments. publicAddress.ts decides what may be contacted, guardedFetch.ts makes the connection,
 * and this file adds limits and errors whose text can be shown and stored.
 */

export { UnsafeUrlError } from './publicAddress';
/** Default transport of `providers().fetch`: connects only to the address that was checked. */
export { guardedFetch } from './guardedFetch';

/** The request was allowed but got no answer. The message is safe to show and to store. */
export class SafeRequestError extends Error {
  constructor(
    readonly reason: 'timeout' | 'network',
    message: string,
  ) {
    super(message);
    this.name = 'SafeRequestError';
  }
}

export interface SafeRequestInput {
  url: string;
  method?: 'GET' | 'HEAD' | 'POST';
  headers?: Record<string, string>;
  body?: string;
  /** For everything together: DNS, connection, headers and body. */
  timeoutMs?: number;
  /** Reading stops here and `truncated` is set. */
  maxBytes?: number;
}

export interface SafeResponse {
  status: number;
  /** Lower-case names. */
  headers: Record<string, string>;
  body: string;
  truncated: boolean;
  durationMs: number;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const DEFAULT_MAX_BYTES = 256 * 1024;
const LOOKUP_TIMEOUT_MS = 5_000;
export const USER_AGENT = 'Bifrost/1.0';

/** Resolves the host and refuses everything that is not a public web address. */
export async function assertSafeUrl(raw: string): Promise<URL> {
  const url = parseWebUrl(raw);
  try {
    await resolveWebUrl(url, AbortSignal.timeout(LOOKUP_TIMEOUT_MS));
  } catch (err) {
    throw toRequestError(err);
  }
  return url;
}

/** One request without following redirects, sent through `providers().fetch`. */
export async function safeRequest(input: SafeRequestInput): Promise<SafeResponse> {
  const url = parseWebUrl(input.url);
  const timeoutMs = input.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const deadline = new AbortController();
  // One timer for the whole exchange. A server that sends a byte now and then cannot stretch it.
  const timer = setTimeout(
    () =>
      deadline.abort(
        new SafeRequestError('timeout', `No complete answer within ${timeoutMs / 1000} seconds`),
      ),
    timeoutMs,
  );
  const started = performance.now();
  try {
    const response = await providers().fetch(url.href, {
      method: input.method ?? 'GET',
      headers: { 'User-Agent': USER_AGENT, ...input.headers },
      body: input.body,
      redirect: 'manual',
      signal: deadline.signal,
    });
    const { body, truncated } = await readText(response, input.maxBytes ?? DEFAULT_MAX_BYTES);
    return {
      status: response.status,
      headers: Object.fromEntries(response.headers),
      body,
      truncated,
      durationMs: Math.round(performance.now() - started),
    };
  } catch (err) {
    throw toRequestError(err);
  } finally {
    clearTimeout(timer);
  }
}

/** Reads at most `maxBytes` of UTF-8 text and closes the connection when there is more. */
async function readText(
  response: Response,
  maxBytes: number,
): Promise<{ body: string; truncated: boolean }> {
  const reader = response.body?.getReader();
  if (!reader) return { body: '', truncated: false };
  const decoder = new TextDecoder();
  let body = '';
  let left = maxBytes;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { body: body + decoder.decode(), truncated: false };
    if (value.byteLength > left) {
      // In streaming mode a character that the limit cuts in half is left out instead of garbled.
      body += decoder.decode(value.subarray(0, left), { stream: true });
      void reader.cancel().catch(() => undefined);
      return { body, truncated: true };
    }
    left -= value.byteLength;
    body += decoder.decode(value, { stream: true });
  }
}

const UNTRUSTED_CERTIFICATE = 'The TLS certificate of the host is not signed by a known authority';
const REASONS: Record<string, string> = {
  ENOTFOUND: 'The host name could not be found',
  EAI_AGAIN: 'The host name could not be looked up at the moment',
  ECONNREFUSED: 'The host refused the connection',
  ECONNRESET: 'The host closed the connection before the answer was complete',
  EPIPE: 'The host closed the connection before the answer was complete',
  ETIMEDOUT: 'The host could not be reached',
  EHOSTUNREACH: 'The host could not be reached',
  ENETUNREACH: 'The host could not be reached',
  CERT_HAS_EXPIRED: 'The TLS certificate of the host has expired',
  ERR_TLS_CERT_ALTNAME_INVALID: 'The TLS certificate belongs to another host name',
  DEPTH_ZERO_SELF_SIGNED_CERT: UNTRUSTED_CERTIFICATE,
  SELF_SIGNED_CERT_IN_CHAIN: UNTRUSTED_CERTIFICATE,
  UNABLE_TO_GET_ISSUER_CERT_LOCALLY: UNTRUSTED_CERTIFICATE,
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: UNTRUSTED_CERTIFICATE,
  HPE_HEADER_OVERFLOW: 'The headers of the answer are too large',
};

/**
 * Node's messages contain addresses and internals, and these texts end up in the web app. So only
 * the error code is used, and only in words of our own.
 */
function toRequestError(err: unknown): Error {
  if (err instanceof UnsafeUrlError || err instanceof SafeRequestError) return err;
  if (err instanceof Error && err.name === 'TimeoutError') {
    return new SafeRequestError('timeout', 'The host name could not be looked up in time');
  }
  const code = errorCode(err) ?? errorCode((err as { cause?: unknown } | null)?.cause);
  if (!code) return new SafeRequestError('network', 'The request failed');
  if (REASONS[code]) return new SafeRequestError('network', REASONS[code]);
  if (code.startsWith('HPE_')) {
    return new SafeRequestError('network', 'The answer was not valid HTTP');
  }
  if (code === 'EPROTO' || code.startsWith('ERR_SSL_')) {
    return new SafeRequestError('network', 'The TLS handshake with the host failed');
  }
  return new SafeRequestError('network', `The request failed (${code})`);
}

function errorCode(err: unknown): string | null {
  const code = (err as { code?: unknown } | null | undefined)?.code;
  return typeof code === 'string' && /^[A-Z][A-Z0-9_]{1,60}$/.test(code) ? code : null;
}
