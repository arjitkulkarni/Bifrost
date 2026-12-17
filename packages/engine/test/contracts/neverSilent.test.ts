import { describe, expect, it } from 'vitest';
import { load, type Change } from './corpus/run';
import { USES_OF_MANY, USES_OF_ONE } from './corpus/uses';

/**
 * The promise behind `passed`: whatever way the code takes to a field, renaming the field is either
 * found or reported as not known. And the other way round, a new field breaks none of them.
 */

const PACKAGES =
  'show, cond, cache, ids, kind, field, cfg, key, emitter, queue, send, timeout, other, memo, run, html_, _, R, $';

const run = (use: string, answer: string) =>
  load({
    name: use,
    endpoint: 'GET /api/x',
    api: {
      'src/app.ts': `import express from 'express';
const app = express();
interface Entry { id: number; name: string; team: string; count: number }
declare const all: Entry[];
app.get('/api/x', (_req, res) => res.json(${answer}));
`,
    },
    web: {
      'src/use.ts': `import { ${PACKAGES} } from 'pkg';
const get = async () => (await fetch('/api/x')).json();
${use}
`,
    },
    changes: [],
  });

const edit = (from: string, to: string): Change => ({
  title: to,
  edits: { 'src/app.ts': [[from, to]] },
  expect: 'failed',
});

describe.each([
  ['one object', 'all[0]!', USES_OF_ONE],
  ['a list', 'all', USES_OF_MANY],
])('a field of %s', (_name, answer, uses) => {
  it.each(uses)('%s', (use) => {
    const pair = run(use, answer);
    const renamed = pair.open(edit('name: string', 'label: string'));
    expect(['failed', 'unknown'], renamed.text).toContain(renamed.status);
    const added = pair.open(edit('name: string', 'name: string; note: string'));
    expect(['passed', 'unknown'], added.text).toContain(added.status);
  });
});
