import type { LookupAddress } from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import type { LookupFunction } from 'node:net';
import { Readable } from 'node:stream';
import { parseWebUrl, resolveWebUrl } from './publicAddress';

/**
 * A `fetch` that only connects to addresses that passed the check in publicAddress.ts.
 *
 * The built-in fetch asks DNS by itself, after any check that ran before it. Whoever runs the name
 * server of a domain can answer the check with a public address and the connection with 127.0.0.1.
 * Here one answer serves both. Redirects go back to the caller and are never followed, because
 * nobody has checked where they lead.
 */
export const guardedFetch: typeof fetch = async (input, init) => {
  // First of all, so that a refused address is reported as such and not as a malformed request.
  const url = parseWebUrl(input instanceof Request ? input.url : input);
  const signal = init?.signal ?? (input instanceof Request ? input.signal : null);
  // Brings the method, the headers and every kind of body into one form. The signal is obeyed below;
  // a Request would leave a listener on it that stays there after the answer.
  const request = new Request(input, { ...init, signal: null });
  const body = request.body ? Buffer.from(await request.arrayBuffer()) : null;
  const addresses = await resolveWebUrl(url, signal);
  signal?.throwIfAborted();
  return send(url, {
    method: request.method,
    // Without compression the limits of the reader count what really arrives.
    headers: { 'accept-encoding': 'identity', ...Object.fromEntries(request.headers) },
    body,
    addresses,
    signal,
  });
};

interface Outgoing {
  method: string;
  headers: Record<string, string>;
  body: Buffer | null;
  addresses: LookupAddress[];
  signal: AbortSignal | null;
}

/** Stands in for DNS while the connection is made, and knows only the checked addresses. */
function answerWith(addresses: LookupAddress[]): LookupFunction {
  return (_hostname, options, callback) => {
    const [first] = addresses;
    process.nextTick(() => {
      if (options.all) callback(null, addresses);
      else callback(null, first!.address, first!.family);
    });
  };
}

const failure = (code: string, message: string) => Object.assign(new Error(message), { code });

function send(url: URL, { method, headers, body, addresses, signal }: Outgoing): Promise<Response> {
  return new Promise((resolve, reject) => {
    const open: typeof https.request = url.protocol === 'https:' ? https.request : http.request;
    const request = open(url, {
      method,
      headers,
      lookup: answerWith(addresses),
      // A connection of its own: one from the shared pool may have been opened without a check.
      agent: false,
      // Set here, so that NODE_TLS_REJECT_UNAUTHORIZED cannot switch certificates off.
      rejectUnauthorized: true,
    });

    let answer: http.IncomingMessage | null = null;
    const stop = () => {
      const reason: unknown = signal?.reason;
      (answer ?? request).destroy(reason instanceof Error ? reason : new Error('aborted'));
    };
    signal?.addEventListener('abort', stop, { once: true });

    // Stays attached after the answer arrived: the connection can still fail, and an 'error' event
    // without a listener would end the process. Rejecting a settled promise does nothing.
    request.on('error', reject);
    request.on('close', () => {
      signal?.removeEventListener('abort', stop);
      // Normally this is settled by now. If it is not, nothing else would ever tell the caller.
      reject(failure('ECONNRESET', 'closed without an answer'));
    });
    request.on('upgrade', (_response, socket) => {
      socket.destroy();
      reject(failure('HPE_UPGRADE', 'switched to another protocol'));
    });
    request.on('response', (incoming) => {
      answer = incoming;
      try {
        resolve(toResponse(incoming));
      } catch (err) {
        // An exception in an event handler would end the process as well.
        incoming.destroy();
        reject(err);
      }
    });
    request.end(body);
  });
}

const WITHOUT_BODY = new Set([204, 205, 304]);

function toResponse(incoming: http.IncomingMessage): Response {
  const status = incoming.statusCode ?? 0;
  if (status < 200 || status > 599) {
    throw failure('HPE_INVALID_STATUS', `the status ${status} does not exist`);
  }
  const headers = new Headers();
  for (const [name, values] of Object.entries(incoming.headersDistinct)) {
    for (const value of values ?? []) headers.append(name, value);
  }
  // The server chooses this text, and `Response` throws on control characters.
  const statusText = (incoming.statusMessage ?? '').replace(/[^\t\x20-\x7e]/g, '');
  if (WITHOUT_BODY.has(status)) {
    // Whatever the server sends after this is not part of the answer.
    incoming.destroy();
    return new Response(null, { status, statusText, headers });
  }
  // Cancelling this stream destroys the connection, so nothing keeps arriving after a size limit.
  return new Response(Readable.toWeb(incoming), { status, statusText, headers });
}
