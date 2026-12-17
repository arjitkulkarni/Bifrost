import { setTimeout as after } from 'node:timers/promises';
import { providers } from '../../context';
import { runInBackground } from '../../lib/background';
import type { Verdict } from './verify';

/**
 * Asks a provider about a credential, but not for every page view: an answer holds for a few
 * minutes, people who look at the same time share one request, and nobody waits longer than a few
 * seconds. This memory belongs to one process. The answers about an organisation's own token are
 * also stored with it, see status.ts.
 */

export const CHECK_HOLDS_MS = 5 * 60_000;
const TRY_AGAIN_MS = 60_000;
const MAX_WAIT_MS = 4_000;
const MAX_REMEMBERED = 1_000;

export interface Checked {
  verdict: Verdict;
  at: Date;
}

const answers = new Map<string, Checked>();
const running = new Map<string, Promise<Checked>>();

/** `credential` identifies the token and its settings. Null means there is no answer yet. */
export async function askAgain(
  credential: string,
  check: () => Promise<Verdict>,
): Promise<Checked | null> {
  const at = providers().now();
  const known = answers.get(credential);
  const holds = known?.verdict.state === 'unclear' ? TRY_AGAIN_MS : CHECK_HOLDS_MS;
  if (known && Math.abs(at.getTime() - known.at.getTime()) < holds) return known;

  let asking = running.get(credential);
  if (!asking) {
    asking = check()
      .then((verdict) => remember(credential, { verdict, at }))
      .finally(() => running.delete(credential));
    running.set(credential, asking);
    // The answer is wanted even if the page that asked has been sent by then.
    runInBackground('integration-check', () => asking!);
  }
  return Promise.race([asking, after(MAX_WAIT_MS, null, { ref: false })]);
}

function remember(credential: string, checked: Checked): Checked {
  answers.delete(credential);
  answers.set(credential, checked);
  if (answers.size > MAX_REMEMBERED) answers.delete(answers.keys().next().value!);
  return checked;
}
