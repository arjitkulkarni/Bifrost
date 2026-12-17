/**
 * Why the language model could not be used.
 *
 * The message is stored with the explanation and shown to people, so it is a sentence of ours that
 * says what to do. It never repeats what the API or the model answered: an error text of the API
 * can contain a part of the key, and an answer can contain anything.
 */

export type AiFailure =
  | 'not_configured'
  | 'authentication'
  | 'forbidden'
  | 'model_unavailable'
  | 'rejected'
  | 'rate_limited'
  | 'server'
  | 'timeout'
  | 'network'
  | 'unreadable'
  | 'truncated'
  | 'refused'
  | 'empty';

export class AiProviderError extends Error {
  constructor(
    readonly kind: AiFailure,
    message: string,
    /** HTTP status, when there was an answer. */
    readonly status: number | null = null,
    /** How long the API asked to wait, in milliseconds. */
    readonly retryAfterMs: number | null = null,
  ) {
    super(message);
    this.name = 'AiProviderError';
  }

  /**
   * The model did its work and the result cannot be used. It has been paid for, and the same
   * request would most likely bring the same answer.
   */
  get wasAnswered(): boolean {
    return this.kind === 'truncated' || this.kind === 'refused' || this.kind === 'empty';
  }

  /** It may work in a moment, with the same request. */
  get isPassing(): boolean {
    return (
      this.kind === 'rate_limited' ||
      this.kind === 'server' ||
      this.kind === 'timeout' ||
      this.kind === 'network' ||
      this.kind === 'unreadable'
    );
  }

  /** It is about this model, so another one may work right away. */
  get isAboutModel(): boolean {
    return this.kind === 'model_unavailable' || this.kind === 'forbidden';
  }
}

/** Error bodies are only searched for what went wrong. Nothing of them is passed on. */
export function errorFromStatus(
  status: number,
  body: string,
  model: string,
  retryAfterMs: number | null,
): AiProviderError {
  const error = (kind: AiFailure, message: string) =>
    new AiProviderError(kind, message, status, retryAfterMs);

  // xAI answers 400 for a wrong key as well as for a request it does not understand.
  if (status === 401 || (status === 400 && /api[ _-]?key/i.test(body))) {
    return error(
      'authentication',
      'xAI does not accept the API key of this server. Its operator has to check XAI_API_KEY.',
    );
  }
  if (status === 403) {
    return error(
      'forbidden',
      `xAI does not let this server use the model ${model}. Its operator has to check the permissions of the API key.`,
    );
  }
  if (status === 404 || status === 410) {
    return error(
      'model_unavailable',
      `xAI does not offer the model ${model}. Check the name of the model, and XAI_BASE_URL of the server.`,
    );
  }
  if (status === 429) {
    const wait = retryAfterMs === null ? '' : ` It asks to wait ${duration(retryAfterMs)}.`;
    return error('rate_limited', `xAI accepts no more requests at the moment.${wait}`);
  }
  if (status === 408 || status >= 500) {
    return error('server', `xAI has a problem at the moment (status ${status}). Try again later.`);
  }
  if (status >= 300 && status < 400) {
    return error(
      'rejected',
      `The address of xAI leads somewhere else (status ${status}). The operator of this server has to check XAI_BASE_URL.`,
    );
  }
  return error(
    'rejected',
    `xAI did not accept the request for the model ${model} (status ${status}).`,
  );
}

/** Errors of the transport. Their own texts can contain addresses of the inner network. */
export function errorFromTransport(err: unknown, timeoutMs: number): AiProviderError {
  if (err instanceof AiProviderError) return err;
  const name = err instanceof Error ? err.name : '';
  return name === 'TimeoutError' || name === 'AbortError'
    ? new AiProviderError(
        'timeout',
        `xAI did not answer within ${duration(timeoutMs)}. Try again later.`,
      )
    : new AiProviderError('network', 'xAI could not be reached. Try again later.');
}

export function duration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 120) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.round(seconds / 60);
  return minutes < 120 ? `${minutes} minutes` : `${Math.round(minutes / 60)} hours`;
}

/** Retry-After holds seconds or a date. Null when it is missing or makes no sense. */
export function parseRetryAfter(value: string | null, now: number): number | null {
  if (!value) return null;
  const seconds = Number(value);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
