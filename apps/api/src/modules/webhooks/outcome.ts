/** What became of an event. `reason` is shown on GitHub, in the list of recent deliveries. */
export interface Outcome {
  status: 'processed' | 'ignored';
  reason: string | null;
}

export const processed: Outcome = { status: 'processed', reason: null };
export const ignored = (reason: string): Outcome => ({ status: 'ignored', reason });

/** The actor of everything that GitHub reports, for the audit log. */
export const GITHUB = { type: 'webhook', id: null, name: 'github' } as const;
