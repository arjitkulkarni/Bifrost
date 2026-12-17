import type { IntegrationDTO } from '@bifrost/shared';

/**
 * `details` is an open record in the contract. What the screens need of it is read here once, so
 * that a field that is missing shows up as unknown and not as a crash.
 */

type Details = IntegrationDTO['details'];

const text = (value: unknown): string | null =>
  typeof value === 'string' && value !== '' ? value : null;
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === 'object' ? (value as Record<string, unknown>) : {};

export interface ConnectionState {
  /** The last time the provider gave a clear answer about the token. */
  checkedAt: string | null;
  /** What is wrong and what to do, when the status is `error`. */
  error: string | null;
  notes: string[];
}

export const connectionState = (details: Details): ConnectionState => ({
  checkedAt: text(details.checkedAt),
  error: text(details.error),
  notes: Array.isArray(details.notes) ? details.notes.filter((n) => typeof n === 'string') : [],
});

export interface VercelSettings {
  teamId: string | null;
  /** "owner/name" to the id or name of a Vercel project. */
  projects: Record<string, string>;
}

export const vercelSettings = (details: Details): VercelSettings => ({
  teamId: text(details.teamId),
  projects: Object.fromEntries(
    Object.entries(record(details.projects)).flatMap(([key, value]) => {
      const project = text(value);
      return project ? [[key, project]] : [];
    }),
  ),
});

export interface XaiState {
  model: string | null;
  enabled: boolean;
  /** Explanations per organisation within 24 hours. */
  dailyLimit: number | null;
  last: { at: string; byModel: boolean; model: string | null; error: string | null } | null;
}

export function xaiState(details: Details): XaiState {
  const last = record(details.lastExplanation);
  const at = text(last.at);
  return {
    model: text(details.model),
    enabled: details.enabled !== false,
    dailyLimit: typeof details.dailyLimit === 'number' ? details.dailyLimit : null,
    last: at
      ? {
          at,
          byModel: text(last.source) !== 'deterministic',
          model: text(last.model),
          error: text(last.error),
        }
      : null,
  };
}
