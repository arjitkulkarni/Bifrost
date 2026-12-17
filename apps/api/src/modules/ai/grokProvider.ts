import { setTimeout as wait } from 'node:timers/promises';
import { getConfig } from '../../config/env';
import { logger } from '../../lib/logger';
import type { AiGenerateInput, AiGenerateResult, AiProvider } from '../../providers/types';
import { AiProviderError, errorFromStatus, errorFromTransport, parseRetryAfter } from './grokError';
import { parseJson, readAnswer } from './grokResponse';

/**
 * Client for the Responses API of xAI (docs.x.ai/developers/rest-api-reference).
 *
 * One call sends at most XAI_MAX_ATTEMPTS requests. A passing failure is tried again after a pause,
 * the last time with the fallback model. When a model is gone or not allowed, the fallback model
 * takes over at once. The key, the prompt and the answer never get into the log or an error.
 */

export interface GrokOptions {
  fetch: typeof fetch;
  sleep: (ms: number) => Promise<unknown>;
  now: () => number;
  /** First pause before another attempt. It doubles every time. */
  baseDelayMs: number;
  /** A longer Retry-After is not waited for. */
  maxWaitMs: number;
  /** All attempts together. A job has a little more than five minutes. */
  totalMs: number;
}

const DEFAULTS: GrokOptions = {
  fetch: (...args) => globalThis.fetch(...args),
  sleep: (ms) => wait(ms),
  now: Date.now,
  baseDelayMs: 1_000,
  maxWaitMs: 20_000,
  totalMs: 200_000,
};

/** Several times what a good explanation needs. Whoever goes on and on is stopped here. */
const MAX_OUTPUT_TOKENS = 16_000;
const MAX_RESPONSE_BYTES = 1_000_000;
const MAX_ERROR_BYTES = 16_000;

/** These models think long before they answer unless they are told otherwise. The others refuse it. */
const HAS_REASONING_EFFORT = /^grok-4\.[3567](?:-latest)?$/;

export class GrokProvider implements AiProvider {
  readonly name = 'grok' as const;
  private readonly options: GrokOptions;

  constructor(options: Partial<GrokOptions> = {}) {
    this.options = { ...DEFAULTS, ...options };
  }

  isConfigured(): boolean {
    return Boolean(getConfig().XAI_API_KEY?.trim());
  }

  async generate(input: AiGenerateInput): Promise<AiGenerateResult> {
    const { XAI_API_KEY, XAI_MODEL, XAI_FALLBACK_MODEL, XAI_MAX_ATTEMPTS } = getConfig();
    const apiKey = XAI_API_KEY?.trim();
    if (!apiKey) {
      throw new AiProviderError('not_configured', 'XAI_API_KEY is not set on this server.');
    }
    const { now, sleep, baseDelayMs, maxWaitMs, totalMs } = this.options;
    const started = now();
    const timeLeft = () => started + totalMs - now();

    const first = input.model?.trim() || XAI_MODEL;
    const fallback = XAI_FALLBACK_MODEL.trim();
    let model = first;
    let failure: AiProviderError | null = null;

    for (let attempt = 1; attempt <= XAI_MAX_ATTEMPTS; attempt++) {
      try {
        const { text, usage } = await this.send(input, model, apiKey, timeLeft());
        const latencyMs = now() - started;
        logger.info({ model, attempt, latencyMs, ...usage }, 'language model answered');
        return {
          // Null tells the caller that the text is not JSON. It stays here and is not logged.
          output: parseJson(text) ?? null,
          rawText: text,
          model,
          usage,
          latencyMs,
          attempts: attempt,
        };
      } catch (err) {
        failure = errorFromTransport(err, getConfig().XAI_TIMEOUT_MS);
        logger.warn(
          { kind: failure.kind, status: failure.status, model, attempt },
          'language model call failed',
        );
      }
      const attemptsLeft = XAI_MAX_ATTEMPTS - attempt;
      const other = fallback && fallback !== model && model === first ? fallback : null;
      if (attemptsLeft === 0 || !(failure.isPassing || failure.isAboutModel)) break;

      const pause = Math.max(failure.retryAfterMs ?? 0, backoff(baseDelayMs, attempt));
      if (other && (failure.isAboutModel || pause > maxWaitMs)) {
        model = other;
        continue;
      }
      if (failure.isAboutModel || pause > maxWaitMs || pause >= timeLeft()) break;
      await sleep(pause);
      // The first model had its chances. A request that is left over is better spent on another one.
      if (other && attemptsLeft === 1) model = other;
    }
    throw failure ?? new AiProviderError('network', 'xAI could not be reached. Try again later.');
  }

  private async send(input: AiGenerateInput, model: string, apiKey: string, timeLeft: number) {
    const { XAI_BASE_URL, XAI_TIMEOUT_MS } = getConfig();
    const response = await this.options.fetch(`${XAI_BASE_URL.replace(/\/+$/, '')}/responses`, {
      method: 'POST',
      headers: {
        authorization: `Bearer ${apiKey}`,
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: JSON.stringify(requestBody(input, model)),
      // Another address must not get the key or the prompt.
      redirect: 'manual',
      // Covers the answer as well, not only its first byte.
      signal: AbortSignal.timeout(Math.max(1, Math.min(XAI_TIMEOUT_MS, timeLeft))),
    });
    if (response.status !== 200) {
      const body = await readText(response, MAX_ERROR_BYTES).catch(() => '');
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'), this.options.now());
      throw errorFromStatus(response.status, body, model, retryAfter);
    }
    return readAnswer(await readText(response, MAX_RESPONSE_BYTES));
  }
}

function requestBody(input: AiGenerateInput, model: string) {
  return {
    model,
    input: [
      { role: 'system', content: input.system },
      { role: 'user', content: input.user },
    ],
    text: {
      format: {
        type: 'json_schema',
        name: input.schemaName,
        schema: input.jsonSchema,
        strict: true,
      },
    },
    max_output_tokens: MAX_OUTPUT_TOKENS,
    // Neither the prompt nor the train of thought stays at xAI.
    store: false,
    include: ['reasoning.encrypted_content'],
    ...(HAS_REASONING_EFFORT.test(model) ? { reasoning: { effort: 'low' } } : {}),
    ...(input.safetyIdentifier ? { safety_identifier: input.safetyIdentifier } : {}),
  };
}

/** A little uneven, so that several jobs do not come back at the same moment. */
const backoff = (baseMs: number, attempt: number): number =>
  Math.round(baseMs * 2 ** (attempt - 1) * (1 + Math.random() * 0.25));

/** The text of an answer, up to a size that no real answer reaches. */
async function readText(response: Response, maxBytes: number): Promise<string> {
  if (!response.body) return '';
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > maxBytes) {
      throw new AiProviderError('unreadable', 'The answer of xAI was too long to be read.');
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}
