import { logger } from './logger';

/**
 * Run work after the HTTP response has been sent.
 *
 * On Vercel, a function instance may be frozen as soon as the response is returned, so work
 * must be registered with `waitUntil` (see vercel.ts) to keep the invocation alive. Everywhere
 * else the promise simply continues on the event loop; it is tracked so tests and graceful
 * shutdown can await all outstanding work with `drainBackground()`.
 */

type KeepAlive = (promise: Promise<unknown>) => void;

const pending = new Set<Promise<unknown>>();
let keepAlive: KeepAlive | null = null;

/** For the entry point of a host that freezes the process between two requests. */
export function keepAliveWith(register: KeepAlive | null): void {
  keepAlive = register;
}

export function runInBackground(label: string, task: () => Promise<unknown>): void {
  const promise = Promise.resolve()
    .then(task)
    .catch((err) => logger.error({ err, label }, 'background task failed'))
    .finally(() => pending.delete(promise));
  pending.add(promise);
  // At once and not after another await: the answer may be on its way out already.
  keepAlive?.(promise);
}

/** Await every background task started so far (and any they start), up to `timeoutMs`. */
export async function drainBackground(timeoutMs = 30_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (pending.size > 0 && Date.now() < deadline) {
    await Promise.race([
      Promise.allSettled([...pending]),
      new Promise((r) => setTimeout(r, Math.max(0, deadline - Date.now()))),
    ]);
  }
}

export const backgroundTaskCount = () => pending.size;
