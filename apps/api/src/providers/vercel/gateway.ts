/**
 * Vercel REST gateway — read-only access to project metadata and environment-variable NAMES.
 *
 * Bifröst compares which env keys each deployment target defines against what the code
 * reads; it never needs (or asks for) values. The env list endpoint is therefore called
 * without `decrypt=true`, and only `key` and `target` are read from the response.
 *
 * Fetch is injected (default: `providers().fetch`) so tests run without network. Failures
 * become `upstreamError('vercel', ...)` and the bearer token never appears in messages.
 */
import { providers } from '../../context';
import { upstreamError } from '../../lib/errors';
import type { VercelGateway } from '../types';

const VERCEL_API = 'https://api.vercel.com';
const TIMEOUT_MS = 15_000;
const MAX_PAGES = 10;
const STANDARD_TARGETS = ['development', 'preview', 'production'] as const;

export interface VercelGatewayOptions {
  fetch?: typeof fetch;
  baseUrl?: string;
}

interface VercelEnvEntry {
  key?: unknown;
  target?: unknown;
}

function scrub(message: string, token: string): string {
  let out = token.length >= 4 ? message.split(token).join('[redacted]') : message;
  out = out.replace(/bearer\s+[A-Za-z0-9._~+/=-]{8,}/gi, 'Bearer [redacted]');
  return out;
}

function targetsOf(entry: VercelEnvEntry): string[] {
  if (typeof entry.target === 'string') return [entry.target];
  if (Array.isArray(entry.target))
    return entry.target.filter((t): t is string => typeof t === 'string');
  return [];
}

export function createVercelGateway(
  token: string,
  teamId?: string,
  options: VercelGatewayOptions = {},
): VercelGateway {
  const baseUrl = (options.baseUrl ?? VERCEL_API).replace(/\/$/, '');

  async function getJson(
    path: string,
    query: Record<string, string>,
    action: string,
  ): Promise<unknown> {
    const url = new URL(baseUrl + path);
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, v);
    if (teamId) url.searchParams.set('teamId', teamId);
    const fetchImpl = options.fetch ?? providers().fetch;
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/json',
          'User-Agent': 'bifrost-integration-assurance',
        },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (err) {
      const reason =
        err instanceof Error
          ? err.name === 'TimeoutError'
            ? 'timed out'
            : err.message
          : 'network error';
      throw upstreamError('vercel', `${action} failed: ${scrub(reason, token)}`);
    }
    const text = await response.text().catch(() => '');
    let body: unknown = null;
    try {
      body = text ? JSON.parse(text) : null;
    } catch {
      body = null;
    }
    if (!response.ok) {
      const apiMessage =
        body &&
        typeof body === 'object' &&
        'error' in body &&
        body.error &&
        typeof body.error === 'object' &&
        'message' in body.error
          ? String((body.error as { message: unknown }).message)
          : response.statusText || 'request failed';
      throw upstreamError(
        'vercel',
        `${action} failed (HTTP ${response.status}): ${scrub(apiMessage, token).slice(0, 300)}`,
        {
          status: response.status,
        },
      );
    }
    if (body === null || typeof body !== 'object')
      throw upstreamError('vercel', `${action} returned an unexpected response`);
    return body;
  }

  return {
    async listEnvKeys(projectId: string) {
      const keys = new Map<string, Set<string>>(
        STANDARD_TARGETS.map((t) => [t, new Set<string>()]),
      );
      const path = `/v10/projects/${encodeURIComponent(projectId)}/env`;
      let until: string | null = null;
      for (let page = 0; page < MAX_PAGES; page++) {
        const body = (await getJson(
          path,
          until ? { until } : {},
          `list env keys of ${projectId}`,
        )) as {
          envs?: unknown;
          pagination?: { next?: unknown };
        };
        const envs: VercelEnvEntry[] = Array.isArray(body.envs)
          ? (body.envs as VercelEnvEntry[])
          : [];
        for (const env of envs) {
          if (typeof env.key !== 'string' || !env.key) continue;
          for (const target of targetsOf(env)) {
            if (!keys.has(target)) keys.set(target, new Set());
            keys.get(target)!.add(env.key);
          }
        }
        const next = body.pagination?.next;
        const nextCursor =
          typeof next === 'number' || typeof next === 'string' ? String(next) : null;
        if (!nextCursor || nextCursor === until || envs.length === 0) break;
        until = nextCursor;
      }
      const result: Record<string, string[]> = {};
      for (const target of [...keys.keys()].sort()) result[target] = [...keys.get(target)!].sort();
      return result;
    },

    async getProject(projectId: string) {
      const body = (await getJson(
        `/v9/projects/${encodeURIComponent(projectId)}`,
        {},
        `get project ${projectId}`,
      )) as {
        id?: unknown;
        name?: unknown;
      };
      if (typeof body.id !== 'string' || typeof body.name !== 'string') {
        throw upstreamError('vercel', `get project ${projectId} returned an unexpected response`);
      }
      return { id: body.id, name: body.name };
    },
  };
}
