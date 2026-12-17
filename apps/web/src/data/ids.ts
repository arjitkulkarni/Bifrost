import type { EdgeKind } from '@bifrost/shared';

/**
 * Identifier helpers, mirrored from @bifrost/shared.
 *
 * Why a mirror: importing a runtime value from the shared package also loads zod, and these
 * helpers are used by the landing page. `boundaries.test.ts` asserts that both versions stay equal.
 */

export const nodeId = {
  repository: (repoKey: string) => `repo:${repoKey}`,
  component: (repoKey: string, componentKey: string) => `component:${repoKey}:${componentKey}`,
  module: (repoKey: string, file: string) => `module:${repoKey}:${file}`,
  endpoint: (repoKey: string, method: string, path: string) =>
    `endpoint:${repoKey}:${method.toUpperCase()} ${path}`,
  collection: (name: string) => `collection:${name}`,
  migration: (repoKey: string, file: string) => `migration:${repoKey}:${file}`,
  envVar: (repoKey: string, key: string) => `env:${repoKey}:${key}`,
  testSuite: (repoKey: string, file: string) => `test:${repoKey}:${file}`,
  environment: (repoKey: string, name: string) => `environment:${repoKey}:${name}`,
};

export const edgeId = (from: string, kind: EdgeKind, to: string) => `${from}|${kind}|${to}`;

export const formatEvidenceId = (sequence: number) => `E-${String(sequence).padStart(3, '0')}`;

/** `component:acme/customer-web:web` -> `{ repoKey: 'acme/customer-web', key: 'web' }`. */
export function parseComponentId(id: string): { repoKey: string; key: string } {
  const [, repoKey = id, ...rest] = id.split(':');
  return { repoKey, key: rest.join(':') };
}

/** "customer-web/web": short enough for a sentence, still names the repository. */
export function componentLabel(id: string): string {
  const { repoKey, key } = parseComponentId(id);
  const repo = repoKey.split('/').pop() ?? repoKey;
  return key ? `${repo}/${key}` : repo;
}

/**
 * Deterministic hex string derived from a name (FNV-1a, re-seeded per 8 characters). It is an
 * identifier and not a security hash: sample records keep the same URL on every visit.
 */
export function stableHex(name: string, length: number): string {
  let out = '';
  for (let round = 0; out.length < length; round++) {
    let h = 0x811c9dc5 ^ Math.imul(round + 1, 0x9e3779b1);
    for (let i = 0; i < name.length; i++) {
      h ^= name.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    h ^= h >>> 15;
    h = Math.imul(h, 0x2c1b3c6d);
    h ^= h >>> 12;
    out += (h >>> 0).toString(16).padStart(8, '0');
  }
  return out.slice(0, length);
}

/** 24 hex characters, the id format the REST contract expects. */
export const stableId = (name: string) => stableHex(`id:${name}`, 24);
/** 40 hex characters, shaped like a commit SHA. */
export const stableSha = (name: string) => stableHex(`sha:${name}`, 40);

export function randomHex(length: number): string {
  const bytes = crypto.getRandomValues(new Uint8Array(Math.ceil(length / 2)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0'))
    .join('')
    .slice(0, length);
}
export const randomId = () => randomHex(24);
export const randomSha = () => randomHex(40);

/** acme/customer-api #184, the rename that breaks the customer web app. Safe to deep link to. */
export const CANONICAL_PULL_REQUEST_ID = stableId('pr:acme/customer-api#184');
