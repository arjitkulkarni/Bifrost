import { createHash, createHmac } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  canonicalJson as sharedCanonicalJson,
  edgeId as sharedEdgeId,
  formatEvidenceId as sharedFormatEvidenceId,
  nodeId as sharedNodeId,
  objectIdSchema,
} from '@bifrost/shared';
import { canonicalJson, hmacSha256Hex, sha256Hex, sha256Js } from './hash';
import { componentLabel, edgeId, formatEvidenceId, nodeId, randomId, stableId } from './ids';

const sources = import.meta.glob<string>('./**/*.ts', {
  query: '?raw',
  import: 'default',
  eager: true,
});

describe('bundle boundaries', () => {
  it('never loads a runtime value from @bifrost/shared, because that pulls in zod', () => {
    const files = Object.entries(sources).filter(([path]) => !path.includes('.test.'));
    expect(files.length).toBeGreaterThan(20);
    for (const [path, source] of files) {
      const imports = source.match(/import[^;]*from '(@bifrost\/shared|zod)'/g) ?? [];
      for (const statement of imports) expect(statement, path).toMatch(/^import type /);
    }
  });

  it('keeps the landing page free of the store, the seeds and the hooks', () => {
    const landing = Object.entries(
      import.meta.glob<string>('../pages/landing/**/*.{ts,tsx}', {
        query: '?raw',
        import: 'default',
        eager: true,
      }),
    ).filter(([path]) => !path.includes('.test.'));
    expect(landing.length).toBeGreaterThan(20);
    for (const [path, source] of landing) {
      const imports = source.matchAll(/import (?!type)[^;]*from '@\/data\/([^']+)'/g);
      for (const [, target] of imports) expect(['ids', 'policy', 'hash'], path).toContain(target);
    }
  });
});

describe('helpers mirrored from @bifrost/shared', () => {
  it('build the same ids', () => {
    expect(nodeId.repository('a/b')).toBe(sharedNodeId.repository('a/b'));
    expect(nodeId.component('a/b', 'c')).toBe(sharedNodeId.component('a/b', 'c'));
    expect(nodeId.module('a/b', 'x.ts')).toBe(sharedNodeId.module('a/b', 'x.ts'));
    expect(nodeId.endpoint('a/b', 'get', '/x')).toBe(sharedNodeId.endpoint('a/b', 'get', '/x'));
    expect(nodeId.collection('x')).toBe(sharedNodeId.collection('x'));
    expect(nodeId.migration('a/b', 'm.js')).toBe(sharedNodeId.migration('a/b', 'm.js'));
    expect(nodeId.envVar('a/b', 'K')).toBe(sharedNodeId.envVar('a/b', 'K'));
    expect(nodeId.testSuite('a/b', 't.ts')).toBe(sharedNodeId.testSuite('a/b', 't.ts'));
    expect(nodeId.environment('a/b', 'prod')).toBe(sharedNodeId.environment('a/b', 'prod'));
    expect(edgeId('a', 'imports', 'b')).toBe(sharedEdgeId('a', 'imports', 'b'));
    expect(formatEvidenceId(7)).toBe(sharedFormatEvidenceId(7));
  });

  it('use the id format of the REST contract', () => {
    expect(objectIdSchema.safeParse(stableId('x')).success).toBe(true);
    expect(objectIdSchema.safeParse(randomId()).success).toBe(true);
    expect(stableId('x')).toBe(stableId('x'));
    expect(stableId('x')).not.toBe(stableId('y'));
    expect(componentLabel('component:acme/web:web')).toBe('web/web');
  });

  it('serialise canonically in the same way', () => {
    const value = { b: [{ z: 1, a: undefined }, null], a: new Date(0), c: { y: 'ü', x: 2 } };
    expect(canonicalJson(value)).toBe(sharedCanonicalJson(value));
  });
});

describe('hashing', () => {
  const samples = ['', 'abc', 'a'.repeat(55), 'a'.repeat(56), 'ü'.repeat(500)];

  it('matches node:crypto through crypto.subtle and in the fallback', async () => {
    for (const text of samples) {
      const expected = createHash('sha256').update(text).digest('hex');
      expect(await sha256Hex(text)).toBe(expected);
      const bytes = sha256Js(new TextEncoder().encode(text));
      expect(Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('')).toBe(expected);
    }
  });

  it('signs like a standard HMAC-SHA256', async () => {
    for (const secret of ['key', 'k'.repeat(100)]) {
      const expected = createHmac('sha256', secret).update('payload').digest('hex');
      expect(await hmacSha256Hex(secret, 'payload')).toBe(expected);
    }
  });
});
