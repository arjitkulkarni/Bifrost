import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import type { FileMap } from '@bifrost/engine';

/** The code that the pipeline tests analyse: the repositories in `examples/` and a few lines. */

/** A commit id that looks like one and is the same in every run. */
export const sha = (name: string): string => createHash('sha1').update(name).digest('hex');

export const API = 'acme/customer-api';
export const WEB = 'acme/customer-web';
export const BASE = sha('api-main');
export const WEB_MAIN = sha('web-main');
export const HEAD = sha('head-1');

// ── Example code ───────────────────────────────────────────────────────

const EXAMPLES = new URL('../../../examples/', import.meta.url);
const TEXT = /\.(?:[cm]?[jt]sx?|json|sql|ya?ml)$/i;

function readFolder(name: string): FileMap {
  const root = fileURLToPath(new URL(`${name}/`, EXAMPLES));
  const files: FileMap = {};
  const visit = (folder: string) => {
    for (const entry of readdirSync(root + folder, { withFileTypes: true })) {
      const path = folder + entry.name;
      if (entry.isDirectory()) {
        if (!['node_modules', 'dist', '.git'].includes(entry.name)) visit(`${path}/`);
      } else if (TEXT.test(entry.name)) {
        files[path] = readFileSync(root + path, 'utf8').replace(/\r\n/g, '\n');
      }
    }
  };
  visit('');
  return files;
}

export const apiFiles: FileMap = readFolder('demo-api');
export const webFiles: FileMap = readFolder('demo-web');
export const breakingFiles: FileMap = {
  ...apiFiles,
  ...readFolder('scenarios/rename-fullname/breaking'),
};
export const compatibleFiles: FileMap = {
  ...apiFiles,
  ...readFolder('scenarios/rename-fullname/fix'),
};
/** One more field in the answer, which breaks nobody. */
export const additiveFiles: FileMap = { ...apiFiles, ...readFolder('scenarios/member-since') };
/** A change of the web app that reads a field the API never had. */
export const phoneFiles: FileMap = { ...webFiles, ...readFolder('scenarios/phone-number') };

/** What the rename leaves behind: six rows from reading the code and three from the runner. */
export const RENAME_KEYS = [
  `contract:GET /api/users/:param:${WEB}/src/api/users.ts`,
  `contract:GET /api/users:${WEB}/src/api/users.ts`,
  `impact:${API}`,
  `migration:${API}/migrations/20261212090000-rename-user-name.js`,
  `schema:${API}/users`,
  `secrets:${API}`,
  `runner:${API}:typecheck`,
  `runner:${API}:unit_tests`,
  `runner:${API}:migration_up_down`,
];
export const RENAME_ROWS = RENAME_KEYS.length;
export const READ_ROWS = RENAME_ROWS - 3;

// ── Small code ─────────────────────────────────────────────────────────

/** A few lines with the same relation, for tests that are not about what a comparison finds. */
const manifest = (id: string, kind: string, checks: object) =>
  JSON.stringify({
    version: 1,
    components: [{ id, name: id, kind, criticality: 'high', paths: ['src/**', 'tests/**'] }],
    checks,
  });

const tinyApp = (answer: string) =>
  [
    "import express from 'express';",
    '',
    'export const app = express();',
    '',
    "app.get('/api/users/:id', (req, res) => {",
    `  res.json({ ${answer} });`,
    '});',
    '',
  ].join('\n');

export const tinyApi: FileMap = {
  'bifrost.config.json': manifest('api', 'backend', {
    typecheck: { command: 'npm run typecheck' },
    test: { command: 'npm test' },
  }),
  'src/app.ts': tinyApp("id: req.params.id, name: 'Ada'"),
  'tests/app.test.ts':
    "import { app } from '../src/app';\ntest('starts', () => expect(app).toBeDefined());\n",
};
export const tinyWeb: FileMap = {
  'bifrost.config.json': manifest('web', 'frontend', {}),
  'src/user.ts': [
    'export async function userName(id: string): Promise<string> {',
    '  const response = await fetch(`/api/users/${id}`);',
    '  const user = (await response.json()) as { id: string; name: string };',
    '  return user.name;',
    '}',
    '',
  ].join('\n'),
};
/** Blocked: the web app reads `name`. */
export const tinyRename: FileMap = {
  ...tinyApi,
  'src/app.ts': tinyApp("id: req.params.id, fullName: 'Ada'"),
};
/** Ready: nobody reads `plan`. */
export const tinyAddition: FileMap = {
  ...tinyApi,
  'src/app.ts': tinyApp("id: req.params.id, name: 'Ada', plan: 'free'"),
};
/** Read in the code: contract, impact and secrets. Executed: type check and unit tests. */
export const TINY_READ = 3;
export const TINY_ROWS = TINY_READ + 2;
export const TYPECHECK = `runner:${API}:typecheck`;
export const UNIT_TESTS = `runner:${API}:unit_tests`;

/** The same files with another bifrost.config.json. */
export function withConfig(
  files: FileMap,
  change: (config: Record<string, any>) => Record<string, any>,
): FileMap {
  const config = change(JSON.parse(files['bifrost.config.json']!) as Record<string, any>);
  return { ...files, 'bifrost.config.json': JSON.stringify(config, null, 2) };
}

export const PREVIEW_ROUTES = [
  { path: '/', method: 'GET', expectStatus: 200, expectJsonKeys: [], required: true },
  {
    path: '/api/users',
    method: 'GET',
    expectStatus: 200,
    expectJsonKeys: ['items'],
    required: true,
  },
];

/** The same files, and the repository declares what a preview deployment has to answer. */
export const withPreview = (files: FileMap, routes: object[] = PREVIEW_ROUTES): FileMap =>
  withConfig(files, (config) => ({ ...config, preview: { provider: 'vercel', routes } }));

/** The 1-based number of the line that contains `text`. */
export function lineOf(files: FileMap, path: string, text: string): number {
  const index = files[path]!.split('\n').findIndex((line) => line.includes(text));
  if (index < 0) throw new Error(`${path} has no line with ${text}`);
  return index + 1;
}
