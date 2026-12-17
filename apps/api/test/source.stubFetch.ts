/** A replaced fetch for tests that run the real Octokit: nothing here reaches the network. */

export type Answer = Response | (() => Response | Promise<Response>);
export type Routes = Record<string, Answer | Answer[]>;

/** Looks like a real token, so a message that contains it would be noticed. */
export const TOKEN = 'ghp_0123456789abcdefghijklmnop';

/** Answers by "METHOD /path?query"; a list is used up one by one and its last entry repeats. */
export function stubFetch(routes: Routes) {
  const calls: Array<{
    route: string;
    host: string;
    authorization: string | null;
    redirect?: RequestInit['redirect'];
    body: string | null;
  }> = [];
  const rest = new Map(
    Object.entries(routes).map(([k, v]) => [k, Array.isArray(v) ? [...v] : [v]]),
  );
  const fetch = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const route = `${init?.method ?? 'GET'} ${decodeURIComponent(url.pathname)}${url.search}`;
    const authorization = new Headers(init?.headers).get('authorization');
    const body = typeof init?.body === 'string' ? init.body : null;
    calls.push({ route, host: url.host, authorization, redirect: init?.redirect, body });
    const answers = rest.get(route) ?? rest.get(route.split('?')[0]!);
    if (!answers) return json({ message: 'Not Found' }, 404);
    const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
    return typeof answer === 'function' ? answer() : answer.clone();
  }) as typeof globalThis.fetch;
  return { fetch, calls, routes: () => calls.map((c) => c.route) };
}

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });

/** A body that ends with a broken connection after its first bytes. */
export const brokenBody = (start: string): ReadableStream<Uint8Array> => {
  let isStarted = false;
  return new ReadableStream({
    pull(controller) {
      if (isStarted) controller.error(new TypeError('terminated'));
      else controller.enqueue(new TextEncoder().encode(start));
      isStarted = true;
    },
  });
};
