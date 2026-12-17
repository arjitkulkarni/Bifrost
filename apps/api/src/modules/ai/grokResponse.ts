import { z } from 'zod';
import type { AiGenerateResult } from '../../providers/types';
import { AiProviderError } from './grokError';

/** Reads the answer of the xAI Responses API: the text, how it ended, and what it cost. */

const count = z
  .number()
  .nullish()
  .transform((n) => (n && Number.isFinite(n) && n > 0 ? n : 0));

const responseSchema = z.object({
  status: z.string().nullish(),
  error: z.unknown().optional(),
  output: z
    .array(
      z.object({
        type: z.string(),
        // Reasoning comes as items of its own and is not part of the answer.
        content: z
          .array(z.object({ type: z.string(), text: z.string().nullish() }))
          .nullish()
          .catch(null),
      }),
    )
    .nullish(),
  usage: z
    .object({
      input_tokens: count,
      input_tokens_details: z.object({ cached_tokens: count }).nullish(),
      output_tokens: count,
      output_tokens_details: z.object({ reasoning_tokens: count }).nullish(),
      total_tokens: count,
    })
    .nullish(),
});

type Usage = AiGenerateResult['usage'];

export function readAnswer(body: string): { text: string; usage: Usage } {
  const { data } = responseSchema.safeParse(parseJson(body));
  if (!data) throw new AiProviderError('unreadable', 'The answer of xAI could not be read.');
  if (data.error) {
    throw new AiProviderError('server', 'xAI could not finish the answer. Try again later.');
  }
  // Half an explanation could leave out exactly the problem that matters.
  if (data.status && data.status !== 'completed') {
    throw new AiProviderError(
      'truncated',
      'The answer of the model was cut off before it was complete.',
    );
  }
  const parts = (data.output ?? [])
    .filter((item) => item.type === 'message')
    .flatMap((item) => item.content ?? []);
  if (parts.some((part) => part.type === 'refusal')) {
    throw new AiProviderError('refused', 'The model declined to explain this result.');
  }
  const text = parts
    .filter((part) => part.type === 'output_text')
    .map((part) => part.text ?? '')
    .join('')
    .trim();
  if (!text) throw new AiProviderError('empty', 'The model sent an empty answer.');
  return { text, usage: usageOf(data.usage) };
}

/** Undefined for anything that is not JSON; the caller decides what that means. */
export function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return undefined;
  }
}

/**
 * The documentation shows reasoning tokens next to the output tokens, other APIs count them in.
 * The total tells which of the two it is. Both cost the same, and here they are always counted in.
 */
function usageOf(usage: z.infer<typeof responseSchema>['usage']): Usage {
  const input = usage?.input_tokens ?? 0;
  const output = usage?.output_tokens ?? 0;
  const reasoning = usage?.output_tokens_details?.reasoning_tokens ?? 0;
  const isSeparate = reasoning > output || usage?.total_tokens === input + output + reasoning;
  return {
    inputTokens: input,
    outputTokens: isSeparate ? output + reasoning : output,
    reasoningTokens: reasoning,
    cachedInputTokens: usage?.input_tokens_details?.cached_tokens ?? 0,
  };
}
