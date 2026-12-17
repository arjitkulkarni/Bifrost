import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { setConfigForTests } from '../src/config/env';
import { logger } from '../src/lib/logger';
import { AiProviderError } from '../src/modules/ai/grokError';
import { GrokProvider, type GrokOptions } from '../src/modules/ai/grokProvider';
import { AI_OUTPUT_JSON_SCHEMA, AI_OUTPUT_SCHEMA_NAME } from '../src/modules/ai/schema';
import { StubServer, answered, hungUp, json, silent, stalled, type Reply } from './ai.stubServer';

/** GrokProvider against a server on this machine. The real API is never called. */

const KEY = `xai-${'t3St'.repeat(8)}`;
const MODEL = 'grok-4.3';
const FALLBACK = 'grok-4.20-0309-non-reasoning';
const QUESTION = {
  system: 'You explain results.',
  user: 'The private question of this test.',
  jsonSchema: AI_OUTPUT_JSON_SCHEMA,
  schemaName: AI_OUTPUT_SCHEMA_NAME,
  safetyIdentifier: 'org-pseudonym',
};

let server: StubServer;
let pauses: number[] = [];
const provider = (options: Partial<GrokOptions> = {}) =>
  new GrokProvider({
    sleep: (ms) => {
      pauses.push(ms);
      return Promise.resolve();
    },
    ...options,
  });

async function failure(replies: Reply[], options?: Partial<GrokOptions>): Promise<AiProviderError> {
  server.expect(...replies);
  const error: unknown = await provider(options)
    .generate(QUESTION)
    .then(
      () => null,
      (err: unknown) => err,
    );
  expect(error).toBeInstanceOf(AiProviderError);
  return error as AiProviderError;
}

beforeAll(async () => {
  server = await StubServer.start();
});
afterAll(() => server.stop());

beforeEach(() => {
  pauses = [];
  setConfigForTests({
    XAI_API_KEY: KEY,
    XAI_BASE_URL: `${server.url}/v1/`,
    XAI_MODEL: MODEL,
    XAI_FALLBACK_MODEL: FALLBACK,
    XAI_TIMEOUT_MS: '5000',
    XAI_MAX_ATTEMPTS: '3',
  });
});

describe('the request', () => {
  it('has the form of the Responses API and leaves nothing behind at xAI', async () => {
    server.expect(answered('{}'));
    await provider().generate(QUESTION);
    expect(server.requests).toHaveLength(1);
    const { method, path, headers, body } = server.requests[0]!;
    expect([method, path]).toEqual(['POST', '/v1/responses']);
    expect(headers.authorization).toBe(`Bearer ${KEY}`);
    expect(headers['content-type']).toBe('application/json');
    expect(body).toEqual({
      model: MODEL,
      input: [
        { role: 'system', content: QUESTION.system },
        { role: 'user', content: QUESTION.user },
      ],
      text: {
        format: {
          type: 'json_schema',
          name: 'bifrost_integration_analysis',
          schema: AI_OUTPUT_JSON_SCHEMA,
          strict: true,
        },
      },
      max_output_tokens: 16_000,
      store: false,
      include: ['reasoning.encrypted_content'],
      reasoning: { effort: 'low' },
      safety_identifier: 'org-pseudonym',
    });
  });

  it('asks the model of the organisation, and sets an effort only where it is allowed', async () => {
    server.expect(answered('{}'), answered('{}'));
    const result = await provider().generate({ ...QUESTION, model: FALLBACK });
    expect(result.model).toBe(FALLBACK);
    expect(server.models).toEqual([FALLBACK]);
    expect(server.requests[0]!.body).not.toHaveProperty('reasoning');
    await provider().generate({ ...QUESTION, model: 'grok-4.7' });
    expect(server.requests[1]!.body.reasoning).toEqual({ effort: 'low' });
  });

  it('is not sent without a key', async () => {
    for (const key of [undefined, '   ']) {
      setConfigForTests({ XAI_API_KEY: key });
      expect(provider().isConfigured()).toBe(false);
      expect((await failure([])).kind).toBe('not_configured');
      expect(server.requests).toEqual([]);
    }
    setConfigForTests({ XAI_API_KEY: KEY });
    expect(provider().isConfigured()).toBe(true);
  });
});

describe('the answer', () => {
  it('comes with its text, its model and what it took', async () => {
    server.expect(answered('{"headline":"x"}'));
    const result = await provider().generate(QUESTION);
    expect(result).toMatchObject({
      output: { headline: 'x' },
      rawText: '{"headline":"x"}',
      model: MODEL,
      attempts: 1,
      // Reasoning is counted next to the output in this answer, and it costs the same.
      usage: {
        inputTokens: 1_200,
        outputTokens: 800,
        reasoningTokens: 500,
        cachedInputTokens: 200,
      },
    });
    expect(result.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('does not count reasoning twice when it is part of the output', async () => {
    const counts = { output_tokens_details: { reasoning_tokens: 100 }, total_tokens: 1_500 };
    server.expect(answered('{}', {}, counts));
    const { usage } = await provider().generate(QUESTION);
    expect(usage).toMatchObject({ outputTokens: 300, reasoningTokens: 100 });
  });

  it('may come in parts and without counts', async () => {
    const part = (text: string) => ({ type: 'output_text', text });
    server.expect(
      answered('', {
        usage: undefined,
        output: [
          { type: 'message', content: [part('{"a":'), part('1}')] },
          { type: 'some_tool_call', content: 'ignored' },
        ],
      }),
    );
    const result = await provider().generate(QUESTION);
    expect(result.output).toEqual({ a: 1 });
    expect(result.usage).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      reasoningTokens: 0,
      cachedInputTokens: 0,
    });
  });

  it('is null when the text is not JSON, and it is not asked for again', async () => {
    server.expect(answered('Sure! Here is the explanation: {"headline"'));
    const result = await provider().generate(QUESTION);
    expect(result.output).toBeNull();
    expect(server.requests).toHaveLength(1);
  });

  it.each([
    [
      'cut off',
      { status: 'incomplete', incomplete_details: { reason: 'max_output_tokens' } },
      'truncated',
      'The answer of the model was cut off before it was complete.',
    ],
    [
      'a refusal',
      { output: [{ type: 'message', content: [{ type: 'refusal', refusal: 'No: secret' }] }] },
      'refused',
      'The model declined to explain this result.',
    ],
    ['empty', { output: [] }, 'empty', 'The model sent an empty answer.'],
  ])('that is %s ends the work at once', async (_name, overrides, kind, message) => {
    const error = await failure([answered('{"headline":"half', overrides)]);
    expect(error).toMatchObject({ kind, message, wasAnswered: true });
    expect(server.requests).toHaveLength(1);
    expect(pauses).toEqual([]);
  });
});

describe('a failure that may pass', () => {
  it('is tried again after the pause that the API asks for', async () => {
    server.expect(json(429, { error: 'slow down' }, { 'retry-after': '7' }), answered('{}'));
    const result = await provider().generate(QUESTION);
    expect(result.attempts).toBe(2);
    expect(pauses).toEqual([7_000]);
    expect(server.models).toEqual([MODEL, MODEL]);
  });

  it('understands a date as well', async () => {
    const now = Date.parse('2026-12-16T10:00:00Z');
    const date = new Date(now + 9_000).toUTCString();
    server.expect(json(429, '', { 'retry-after': date }), answered('{}'));
    await provider({ now: () => now }).generate(QUESTION);
    expect(pauses).toEqual([9_000]);
  });

  it('is not waited for when the pause is long: the other model takes over', async () => {
    server.expect(json(429, '', { 'retry-after': '3600' }), answered('{}'));
    const result = await provider().generate(QUESTION);
    expect(pauses).toEqual([]);
    expect(result).toMatchObject({ model: FALLBACK, attempts: 2 });
  });

  it('says how long to wait when there is no other model', async () => {
    setConfigForTests({ XAI_FALLBACK_MODEL: '' });
    const error = await failure([json(429, '', { 'retry-after': '600' })]);
    expect(error).toMatchObject({
      kind: 'rate_limited',
      status: 429,
      message: 'xAI accepts no more requests at the moment. It asks to wait 10 minutes.',
    });
    expect(server.requests).toHaveLength(1);
  });

  it('doubles the pause, and spends the last attempt on the other model', async () => {
    const error = await failure([json(500, ''), json(503, ''), json(502, '')]);
    expect(error).toMatchObject({
      kind: 'server',
      message: 'xAI has a problem at the moment (status 502). Try again later.',
    });
    expect(server.models).toEqual([MODEL, MODEL, FALLBACK]);
    expect(pauses).toHaveLength(2);
    expect(pauses[0]).toBeGreaterThanOrEqual(1_000);
    expect(pauses[0]).toBeLessThanOrEqual(1_250);
    expect(pauses[1]).toBeGreaterThanOrEqual(2_000);
    expect(pauses[1]).toBeLessThanOrEqual(2_500);
  });

  it('recovers with the other model', async () => {
    server.expect(json(500, ''), json(500, ''), answered('{"headline":"x"}'));
    expect(await provider().generate(QUESTION)).toMatchObject({ model: FALLBACK, attempts: 3 });
  });

  it.each([
    ['1', 1],
    ['2', 2],
    ['5', 5],
  ])('is tried %s times in all when that is the limit', async (limit, count) => {
    setConfigForTests({ XAI_MAX_ATTEMPTS: limit });
    await failure(Array.from({ length: 6 }, () => json(500, '')));
    expect(server.requests).toHaveLength(count);
    expect(pauses).toHaveLength(count - 1);
  });

  it('is an answer that never comes, and one that stops in the middle', async () => {
    setConfigForTests({ XAI_TIMEOUT_MS: '250', XAI_MAX_ATTEMPTS: '2' });
    const started = Date.now();
    const error = await failure([silent, stalled]);
    expect(error).toMatchObject({
      kind: 'timeout',
      status: null,
      message: 'xAI did not answer within 1 second. Try again later.',
    });
    expect(server.requests).toHaveLength(2);
    expect(Date.now() - started).toBeLessThan(4_000);
  });

  it('is a connection that breaks or never was', async () => {
    server.expect(hungUp, answered('{}'));
    expect((await provider().generate(QUESTION)).attempts).toBe(2);

    const closed = await StubServer.start();
    await closed.stop();
    setConfigForTests({ XAI_BASE_URL: closed.url });
    const error = await failure([]);
    expect(error).toMatchObject({
      kind: 'network',
      message: 'xAI could not be reached. Try again later.',
    });
  });

  it.each([
    ['a page instead of an answer', json(200, '<html>maintenance</html>')],
    ['an error inside of an answer', json(200, { status: 'failed', error: { code: 'x' } })],
    ['an answer without an end', json(200, `{"a":"${'x'.repeat(1_100_000)}"}`)],
  ])('is %s', async (_name, reply) => {
    server.expect(reply, answered('{}'));
    expect((await provider().generate(QUESTION)).attempts).toBe(2);
  });

  it('is given up when the time of the job runs out', async () => {
    let clock = 0;
    const slow: Partial<GrokOptions> = { totalMs: 3_000, now: () => (clock += 900) };
    await failure([json(500, ''), json(500, ''), json(500, '')], slow);
    expect(server.requests).toHaveLength(1);
  });
});

describe('a failure that stays', () => {
  it.each([403, 404, 410])('%i hands over to the other model at once', async (status) => {
    server.expect(json(status, { error: 'no such model' }), answered('{}'));
    const result = await provider().generate(QUESTION);
    expect(result).toMatchObject({ model: FALLBACK, attempts: 2 });
    expect(pauses).toEqual([]);
  });

  it('names the model when the other one does not exist either', async () => {
    const error = await failure([json(404, ''), json(404, '')]);
    expect(error.kind).toBe('model_unavailable');
    expect(error.message).toContain(FALLBACK);
    expect(server.requests).toHaveLength(2);
  });

  it('does not try a model that is its own replacement', async () => {
    setConfigForTests({ XAI_FALLBACK_MODEL: MODEL });
    expect((await failure([json(404, '')])).message).toContain(MODEL);
    expect(server.requests).toHaveLength(1);
  });

  it.each([
    [401, { error: 'Unauthorized' }],
    [400, { code: 'x', error: `Incorrect API key provided: ${KEY}. See console.x.ai.` }],
  ])('%i for a wrong key is told once, without the key', async (status, body) => {
    const error = await failure([json(status, body)]);
    expect(error).toMatchObject({
      kind: 'authentication',
      message:
        'xAI does not accept the API key of this server. Its operator has to check XAI_API_KEY.',
    });
    expect(server.requests).toHaveLength(1);
  });

  it.each([400, 422, 418])('%i is not asked again', async (status) => {
    const error = await failure([json(status, { error: 'text.format is invalid' })]);
    expect(error.kind).toBe('rejected');
    expect(error.message).toBe(
      `xAI did not accept the request for the model ${MODEL} (status ${status}).`,
    );
    expect(server.requests).toHaveLength(1);
  });

  it('never follows to another address, which would get the key', async () => {
    const other = await StubServer.start();
    for (const status of [301, 302, 307, 308]) {
      const error = await failure([json(status, '', { location: `${other.url}/v1/responses` })]);
      expect(error.kind).toBe('rejected');
      expect(error.message).toContain('XAI_BASE_URL');
    }
    expect(other.requests).toEqual([]);
    await other.stop();
  });
});

describe('what others get to see', () => {
  it('is neither the key nor the question nor the answer', async () => {
    const logged: unknown[] = [];
    const spies = (['debug', 'info', 'warn', 'error'] as const).map((level) =>
      vi.spyOn(logger, level).mockImplementation((...args: unknown[]) => {
        logged.push(args.map((arg) => (arg instanceof Error ? arg.stack : arg)));
      }),
    );
    const errors = [
      await failure([json(400, `Incorrect API key provided: ${KEY}`)]),
      await failure([json(500, QUESTION.user), hungUp, json(500, 'internal')]),
      await failure([answered('The private answer', { status: 'incomplete' })]),
    ];
    server.expect(answered('{"a":"The private answer"}'));
    await provider().generate(QUESTION);
    for (const spy of spies) spy.mockRestore();

    expect(logged.length).toBeGreaterThanOrEqual(6);
    const seen = JSON.stringify([logged, errors.map((e) => [e.message, e.stack, { ...e }])]);
    for (const secret of [KEY, QUESTION.user, QUESTION.system, 'private answer', server.url]) {
      expect(seen).not.toContain(secret);
    }
    expect(JSON.stringify(logged.at(-1))).toContain('"outputTokens":800');
  });
});
