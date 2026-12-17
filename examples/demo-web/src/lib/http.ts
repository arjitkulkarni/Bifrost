/**
 * The one place that talks to the Accounts API. VITE_API_URL is the origin of the API; without it
 * requests go to the origin that serves this app.
 */

// Vite defines `env`. The tests run in plain Node, where it does not exist.
const API_URL = import.meta.env?.VITE_API_URL ?? '';

export class HttpError extends Error {
  readonly status: number;

  constructor(status: number, path: string) {
    super(`GET ${path} failed with status ${status}`);
    this.name = 'HttpError';
    this.status = status;
  }
}

/**
 * Loads a JSON document. `T` is what the caller expects; nothing checks at run time that the API
 * still sends it.
 */
export async function getJson<T>(path: string, signal?: AbortSignal): Promise<T> {
  const response = await fetch(`${API_URL}${path}`, {
    headers: { accept: 'application/json' },
    signal,
  });
  if (!response.ok) throw new HttpError(response.status, path);
  return (await response.json()) as T;
}
