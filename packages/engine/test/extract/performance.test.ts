import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { consumer, endpoint, extract, readsOf, structure } from './helpers';

/**
 * A generated monorepo of about 1,500 source files with the patterns that cost the most:
 * cross-file services, shared wrappers with hundreds of callers, and names used everywhere.
 */

const FEATURES = 250;
const TARGET_MS = 15_000;

function monorepo(features: number): FileMap {
  const files: FileMap = {
    'package.json': '{"workspaces":["packages/*","apps/*"]}',
    'bifrost.config.json': JSON.stringify({
      components: [
        { id: 'api', name: 'API', kind: 'backend', paths: ['apps/api/**'] },
        { id: 'web', name: 'Web', kind: 'frontend', paths: ['apps/web/**'] },
      ],
      database: { migrationsDir: 'apps/api/migrations' },
    }),
    'packages/http/package.json': '{"name":"@acme/http","main":"src/index.ts"}',
    'packages/http/src/index.ts': `const API_URL = import.meta.env.VITE_API_URL;
export async function request<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(\`\${API_URL}\${path}\`, init);
  if (!res.ok) throw new Error((await res.json()).message);
  return (await res.json()) as T;
}
export const get = <T>(path: string) => request<T>(path);`,
  };
  const mounts: string[] = [];
  const imports: string[] = [];
  for (let i = 0; i < features; i++) {
    const base = `apps/api/src/feature${i}`;
    imports.push(`import { router${i} } from './feature${i}/routes';`);
    mounts.push(`app.use('/api/feature${i}', router${i});`);
    files[`${base}/model.ts`] = `import mongoose from 'mongoose';
export const Model${i} = mongoose.model('Feature${i}', new mongoose.Schema({ name: { type: String, required: true }, count: Number }, { timestamps: true }));`;
    files[`${base}/service.ts`] = `import { Model${i} } from './model';
export interface Item${i} { id: string; name: string; count: number; owner: { id: string; email: string }; tags: string[] }
const toItem = (row: any): Item${i} => ({ id: String(row._id), name: row.name, count: row.count, owner: row.owner, tags: [] });
export async function find(id: string) { const row = await Model${i}.findById(id); return row ? toItem(row) : null; }
export async function list() { return (await Model${i}.find({ name: 'x' }).sort({ count: 1 })).map(toItem); }`;
    files[`${base}/routes.ts`] = `import { Router } from 'express';
import { find, list } from './service';
export const router${i} = Router();
router${i}.get('/', async (req, res) => res.json({ items: await list(), limit: Number(process.env.LIMIT_${i}) }));
router${i}.get('/:id', async (req, res) => {
  const item = await find(req.params.id);
  if (!item) return res.status(404).json({ error: 'missing' });
  res.json(item);
});`;
    files[`apps/api/migrations/${1000 + i}-change.js`] =
      `export const up = (db) => db.collection('feature${i}').updateMany({}, { $rename: { old: 'name' } });\nexport const down = (db) => db.collection('feature${i}').updateMany({}, { $rename: { name: 'old' } });`;
    files[`apps/web/src/api/feature${i}.ts`] = `import { get } from '@acme/http';
export interface Feature${i} { id: string; name: string; count: number; owner: { email: string } }
export const load${i} = (id: string) => get<Feature${i}>(\`/api/feature${i}/\${id}\`);
export const list${i} = () => get<{ items: Feature${i}[] }>('/api/feature${i}');`;
    files[`apps/web/src/pages/Feature${i}.tsx`] = `import { useQuery } from '@tanstack/react-query';
import { load${i}, list${i} } from '../api/feature${i}';
export function Feature${i}({ id }: { id: string }) {
  const { data } = useQuery({ queryKey: ['f', id], queryFn: () => load${i}(id) });
  const all = useQuery({ queryKey: ['all'], queryFn: list${i} });
  if (!data) return null;
  return <p title={data.name}>{data.owner.email}{all.data?.items.map((item) => item.count)}</p>;
}`;
  }
  files['apps/api/src/app.ts'] =
    `import express from 'express';\n${imports.join('\n')}\nconst app = express();\n${mounts.join('\n')}`;
  return files;
}

describe('performance', () => {
  it('analyses about 1,500 files within the target', { timeout: 60_000 }, () => {
    const files = monorepo(FEATURES);
    const count = Object.keys(files).filter((f) => /\.[jt]sx?$/.test(f)).length;
    expect(count).toBeGreaterThanOrEqual(1500);

    const start = performance.now();
    const model = extract(files);
    const elapsed = performance.now() - start;

    expect(model.endpoints).toHaveLength(FEATURES * 2);
    expect(model.consumers).toHaveLength(FEATURES * 2);
    expect(model.dbModels).toHaveLength(FEATURES);
    expect(model.migrations).toHaveLength(FEATURES);
    expect(model.envRefs).toHaveLength(FEATURES + 1);
    // Speed must not come from giving up: the last feature is described as well as the first.
    const last = FEATURES - 1;
    expect(structure(endpoint(model, `GET /api/feature${last}/:param`).response)).toEqual({
      id: 'string',
      name: 'string',
      count: 'number',
      owner: { id: 'string', email: 'string' },
      tags: ['string'],
    });
    const page = `apps/web/src/pages/Feature${last}.tsx`;
    expect(readsOf(consumer(model, `GET /api/feature${last}/:param`))).toEqual([
      `name @ ${page}:7`,
      `owner @ ${page}:7`,
      `owner.email @ ${page}:7`,
    ]);
    expect(readsOf(consumer(model, `GET /api/feature${last}`))).toEqual([
      `items @ ${page}:7`,
      `items.count @ ${page}:7`,
    ]);
    expect(elapsed).toBeLessThan(TARGET_MS);
  });

  it('stops at the file limit and says what was left out', () => {
    const model = extract(monorepo(10), { maxSourceFiles: 20 });
    expect(model.modules).toHaveLength(20);
    expect(model.diagnostics.some((d) => d.code === 'file_limit')).toBe(true);
  });
});
