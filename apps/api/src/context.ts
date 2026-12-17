import type {
  AiProvider,
  GitHubGateway,
  SourceProvider,
  ValidationRunner,
  VercelGateway,
} from './providers/types';

/**
 * Provider registry (lightweight dependency injection).
 *
 * Production code calls `providers().github(token)` etc. Tests replace any provider with a
 * fake via `setProviders({ ... })` and restore with `resetProviders()`. Default factories
 * are loaded lazily from `providers/registry.ts`.
 */
export interface Providers {
  source(kind: 'github' | 'local'): SourceProvider;
  github(token: string): GitHubGateway;
  vercel(token: string, teamId?: string | null): VercelGateway;
  runner(kind: 'github_actions' | 'local'): ValidationRunner;
  ai(): AiProvider;
  /**
   * Transport for addresses that people or repositories supply (preview checks, webhooks). Call it
   * through lib/safeHttp.ts, which adds time and size limits.
   */
  fetch: typeof fetch;
  now(): Date;
}

let defaults: Providers | null = null;
let overrides: Partial<Providers> = {};

export function registerDefaultProviders(p: Providers): void {
  defaults = p;
}

export function providers(): Providers {
  if (!defaults) {
    throw new Error(
      'Default providers not registered — import "./providers/registry" during startup',
    );
  }
  return { ...defaults, ...overrides };
}

export function setProviders(partial: Partial<Providers>): void {
  overrides = { ...overrides, ...partial };
}

export function resetProviders(): void {
  overrides = {};
}
