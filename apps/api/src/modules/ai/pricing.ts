/**
 * Cost estimation for xAI usage, so every stored analysis records what it cost.
 *
 * Prices are USD per one million tokens, as published at docs.x.ai/developers/models. Only prices
 * we have verified are listed; any other model is priced with the reference model's rates and
 * flagged `estimated: true`, so analytics never presents a guess as an exact figure.
 *
 * Usage semantics (Responses API): `cachedInputTokens` is a subset of `inputTokens`, and the
 * provider normalises `outputTokens` to include reasoning tokens (both bill at the output rate).
 */

export interface ModelPrice {
  inputPerMillion: number;
  cachedInputPerMillion: number;
  outputPerMillion: number;
}

export const REFERENCE_PRICED_MODEL = 'grok-4.3';

export const MODEL_PRICES: Readonly<Record<string, ModelPrice>> = {
  'grok-4.3': { inputPerMillion: 1.25, cachedInputPerMillion: 0.2, outputPerMillion: 2.5 },
  'grok-4.20-0309-non-reasoning': {
    inputPerMillion: 1.25,
    cachedInputPerMillion: 0.2,
    outputPerMillion: 2.5,
  },
  // Prompts of 200,000 tokens and more cost twice as much; ours stay far below that.
  'grok-4.7': { inputPerMillion: 2.0, cachedInputPerMillion: 0.5, outputPerMillion: 6.0 },
};

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  cachedInputTokens: number;
}

export interface CostEstimate {
  costUsd: number;
  /** True when the model's price is not known and another model's price was used. */
  estimated: boolean;
  /** The price list entry actually used. */
  pricedAs: string;
}

/** Resolve the price for a model: exact match, then a dated/suffixed variant of a known model. */
export function priceForModel(model: string | null | undefined): {
  price: ModelPrice;
  estimated: boolean;
  pricedAs: string;
} {
  const name = (model ?? '').trim().toLowerCase();
  const exact = MODEL_PRICES[name];
  if (exact) return { price: exact, estimated: false, pricedAs: name };
  const prefix = Object.keys(MODEL_PRICES)
    .filter((known) => name.startsWith(`${known}-`))
    .sort((a, b) => b.length - a.length)[0];
  if (prefix) return { price: MODEL_PRICES[prefix]!, estimated: true, pricedAs: prefix };
  return {
    price: MODEL_PRICES[REFERENCE_PRICED_MODEL]!,
    estimated: true,
    pricedAs: REFERENCE_PRICED_MODEL,
  };
}

const nonNegative = (n: number) => (Number.isFinite(n) && n > 0 ? n : 0);

export function estimateCostUsd(model: string | null | undefined, usage: TokenUsage): CostEstimate {
  const { price, estimated, pricedAs } = priceForModel(model);
  const input = nonNegative(usage.inputTokens);
  const cached = Math.min(nonNegative(usage.cachedInputTokens), input);
  const output = nonNegative(usage.outputTokens);
  const cost =
    ((input - cached) * price.inputPerMillion +
      cached * price.cachedInputPerMillion +
      output * price.outputPerMillion) /
    1_000_000;
  return { costUsd: Math.round(cost * 1e6) / 1e6, estimated, pricedAs };
}
