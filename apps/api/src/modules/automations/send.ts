import { STATUS_CODES } from 'node:http';
import type { OutboundEventEnvelope } from '@bifrost/shared';
import { providers } from '../../context';
import type { IOutboundWebhook } from '../../db/models';
import { decryptSecret, hmacSha256Hex } from '../../lib/crypto';
import {
  SafeRequestError,
  USER_AGENT,
  UnsafeUrlError,
  safeRequest,
  type SafeResponse,
} from '../../lib/safeHttp';
import { redact } from '../ai/redact';

/** One signed request to one receiver. Real events and the test button both use it. */

export interface SentEvent {
  headers: Record<string, string>;
  sentAt: Date;
  /** Null when no answer arrived. */
  responseStatus: number | null;
  /** Null when the receiver accepted the event. */
  error: string | null;
  durationMs: number;
}

const TIMEOUT_MS = 10_000;
/** Only the status counts. The text is read to show the beginning of a complaint. */
const MAX_ANSWER_BYTES = 16 * 1024;
const MAX_QUOTE = 300;

const UNREADABLE_SECRET =
  'The signing secret cannot be read any more, probably because the encryption key of the server changed. Delete this webhook and add it again.';

export async function sendEvent(
  target: Pick<IOutboundWebhook, 'url' | 'secretEnc'>,
  envelope: OutboundEventEnvelope,
): Promise<SentEvent> {
  const sentAt = providers().now();
  let secret: string;
  try {
    secret = decryptSecret(target.secretEnc);
  } catch {
    return { headers: {}, sentAt, responseStatus: null, error: UNREADABLE_SECRET, durationMs: 0 };
  }
  const body = JSON.stringify(envelope);
  const headers = signedHeaders(envelope, body, secret, sentAt);
  const started = performance.now();
  try {
    const answer = await safeRequest({
      url: target.url,
      method: 'POST',
      headers,
      body,
      timeoutMs: TIMEOUT_MS,
      maxBytes: MAX_ANSWER_BYTES,
    });
    return {
      headers,
      sentAt,
      responseStatus: answer.status,
      error: complaint(answer),
      durationMs: answer.durationMs,
    };
  } catch (err) {
    if (!(err instanceof UnsafeUrlError || err instanceof SafeRequestError)) throw err;
    const durationMs = Math.round(performance.now() - started);
    return { headers, sentAt, responseStatus: null, error: err.message, durationMs };
  }
}

/**
 * The time is part of what is signed. Without it, whoever recorded a request once could send it
 * again later; a receiver that compares the header with its clock can tell.
 */
function signedHeaders(
  envelope: OutboundEventEnvelope,
  body: string,
  secret: string,
  sentAt: Date,
): Record<string, string> {
  const timestamp = String(Math.floor(sentAt.getTime() / 1000));
  return {
    'Content-Type': 'application/json',
    'User-Agent': USER_AGENT,
    'X-Bifrost-Event': envelope.type,
    // The same for every attempt, so that a receiver can recognise an event it already has.
    'X-Bifrost-Delivery': envelope.id,
    'X-Bifrost-Timestamp': timestamp,
    'X-Bifrost-Signature': `sha256=${hmacSha256Hex(secret, `${timestamp}.${body}`)}`,
  };
}

function complaint({ status, headers, body }: SafeResponse): string | null {
  if (status >= 200 && status < 300) return null;
  const name = STATUS_CODES[status];
  const answered = `The receiver answered ${status}${name ? ` (${name})` : ''}`;
  if (status < 400 && headers.location) {
    return `${answered}. Redirects are not followed: enter the address that it points to.`;
  }
  // Error pages of proxies are all markup and say no more than the status does.
  const quote = headers['content-type']?.includes('html') ? '' : quoted(body);
  return quote ? `${answered}: ${quote}` : answered;
}

function quoted(body: string): string {
  // Cut before the patterns of `redact` run, because the receiver chooses this text and its length.
  const text = redact(body.slice(0, 2_000))
    .replace(/[\u0000-\u001f\u007f-\u009f\s]+/g, ' ')
    .trim();
  return text.length > MAX_QUOTE ? `${text.slice(0, MAX_QUOTE - 1)}…` : text;
}
