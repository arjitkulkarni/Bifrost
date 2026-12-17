/**
 * A signed-in client for the REST API, as a browser would be one: it keeps the session cookies and
 * sends the CSRF token with every change.
 *
 *   const request = createClient('http://localhost:4000');
 *   await request('POST /auth/register', { ... });
 *   const projects = await request('GET /projects');
 */
export function createClient(origin) {
  const cookies = new Map();

  return async function request(route, body) {
    const [method, path] = route.split(' ');
    const response = await fetch(`${origin}/api/v1${path}`, {
      method,
      headers: {
        accept: 'application/json',
        // Creating repositories blocks this process for longer than the API keeps a connection open.
        connection: 'close',
        cookie: [...cookies].map(([name, value]) => `${name}=${value}`).join('; '),
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        ...(method === 'GET'
          ? {}
          : { 'x-bifrost-csrf': decodeURIComponent(cookies.get('bf_csrf') ?? '') }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    for (const line of response.headers.getSetCookie()) {
      const [, name, value] = /^([^=]+)=([^;]*)/.exec(line) ?? [];
      if (value) cookies.set(name, value);
      else cookies.delete(name);
    }
    const text = await response.text();
    const answer = text ? JSON.parse(text) : null;
    if (!response.ok)
      throw new Error(`${route}: ${answer?.error?.message ?? `status ${response.status}`}`);
    return answer;
  };
}

/** Calls `look` until it returns something. */
export async function until(look, { what, seconds = 300, every = 1_000 }) {
  for (const end = Date.now() + seconds * 1_000; Date.now() < end;) {
    const found = await look();
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, every));
  }
  throw new Error(`Gave up after ${seconds} seconds: ${what}.`);
}
