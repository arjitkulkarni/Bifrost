import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { endpoint, extract, structure } from './helpers';

/**
 * The type of a variable does not tell what was removed from the object, or added to it, before it
 * is sent. The response is what `res.json()` gets at that moment.
 */

const TYPES = `interface User { id: string; name: string; email?: string; secret?: string; tags: string[] }
declare function load(id: string): Promise<User>;
declare function all(): Promise<User[]>;
declare function cond(): boolean;
declare function audit(entry: unknown): void;
`;

const respond = (body: string, more: FileMap = {}, file = 'src/app.ts') =>
  structure(
    endpoint(
      extract({
        [file]: `import express from 'express';
${file.endsWith('.ts') ? TYPES : "import { load, all } from './db';\n"}const app = express();
app.get('/x', async (req, res) => {
  ${body}
});`,
        ...more,
      }),
      'GET /x',
    ).response,
  ) as Record<string, unknown>;

const USER = {
  id: 'string',
  name: 'string',
  'email?': 'string',
  'secret?': 'string',
  tags: ['string'],
};
const { 'secret?': _secret, ...SAFE } = USER;

describe('objects that change before they are sent', () => {
  it.each([
    ['delete', 'const u = await load(req.params.id); delete u.secret; res.json(u);'],
    [
      'delete with a literal key',
      "const u = await load(req.params.id); delete u['secret']; res.json(u);",
    ],
    ['undefined', 'const u = await load(req.params.id); u.secret = undefined; res.json(u);'],
    [
      'after a check',
      'const u = await load(req.params.id); if (!u) return res.sendStatus(404); delete u.secret; res.json(u);',
    ],
    [
      'in a copy',
      'const u = await load(req.params.id); const copy = { ...u }; delete copy.secret; res.json(copy);',
    ],
    [
      'in a local helper',
      'const strip = (x: User) => { delete x.secret; return x; }; res.json(strip(await load(req.params.id)));',
    ],
  ])('%s', (_name, body) => {
    expect(respond(body)).toEqual(SAFE);
  });

  it('in every entry of a list', () => {
    const body = 'const us = await all(); for (const u of us) delete u.secret; res.json(us);';
    expect(respond(body)).toEqual([SAFE]);
    expect(
      respond('const us = await all(); us.forEach((u) => { delete u.secret; }); res.json(us);'),
    ).toEqual([SAFE]);
  });

  it.each([
    [
      'only sometimes',
      'const u = await load(req.params.id); if (cond()) delete u.secret; res.json(u);',
    ],
    ['after sending', 'const u = await load(req.params.id); res.json(u); delete u.secret;'],
    [
      'in another object',
      'const u = await load(req.params.id); const log = { ...u }; delete log.secret; audit(log); res.json(u);',
    ],
  ])('keeps the field when it is removed %s', (_name, body) => {
    expect(respond(body)).toEqual(USER);
  });

  it('adds what JavaScript code adds later', () => {
    const db = {
      'src/db.js':
        "export const load = async (id) => ({ id, name: 'Ada' });\nexport const all = async () => [];",
    };
    const js = (body: string) => respond(body, db, 'src/app.js');
    expect(js('const body = {}; body.id = 1; body.name = "x"; res.json(body);')).toEqual({
      id: 'number',
      name: 'string',
    });
    expect(
      js('const body = { id: 1 }; if (req.query.all) body.more = true; res.json(body);'),
    ).toEqual({
      id: 'number',
      'more?': 'boolean',
    });
    expect(
      js(
        'const out = []; for (const u of await all()) out.push({ id: u.id, n: 1 }); res.json(out);',
      ),
    ).toEqual([{ id: 'unknown', n: 'number' }]);
  });

  it.each([
    ['through another name', 'const copy = u; delete copy.secret; res.json(u);'],
    ['through Reflect', "Reflect.deleteProperty(u, 'secret'); res.json(u);", 'unknown'],
    ['by a new value', 'let sent = u; sent = { ...u, secret: undefined }; res.json(sent);'],
    [
      'before it is loaded again',
      'let v = u; delete v.secret; v = await load("2"); res.json(v);',
      USER,
    ],
  ])('follows a field that is removed %s', (_name, body, sent: unknown = SAFE) => {
    expect(respond(`const u = await load(req.params.id); ${body}`)).toEqual(sent);
  });

  it('reads the old value where a change uses it', () => {
    const store = {
      'src/db.js': `const rows = [{ id: 1, mail: 'a' }, { id: 2, mail: null }];
export const all = async () => rows;
export const load = async () => rows[0];`,
    };
    const body =
      'res.json((await all()).map((u) => { u.label = u.id; delete u.mail; return u; }));';
    const entry = { id: 'number', label: 'number' };
    expect(respond(body, store, 'src/app.js')).toEqual([entry]);
  });

  it('does not turn the values of a variable into constants', () => {
    const body = "let state = 'new'; if (cond()) state = 'done'; res.json({ state });";
    expect(respond(body)).toEqual({ state: 'string' });
  });

  it('gives up when the changed name is not known', () => {
    const body = 'const body = {}; for (const k of keys) body[k] = row[k]; res.json(body);';
    expect(respond(body, { 'src/db.js': 'export {}' }, 'src/app.js')).toBe('unknown');
  });
});

describe('bodies of failed requests', () => {
  const errors = (files: FileMap) => structure(endpoint(extract(files), 'GET /x').errorResponse);
  const HEAD = `import express from 'express';\nconst app = express();\n`;

  it('are kept apart from the response', () => {
    const files = {
      'src/app.ts': `${HEAD}app.get('/x', (req, res) => {
  if (!req.query.a) return res.status(400).json({ error: 'a is missing' });
  res.json({ ok: true });
});`,
    };
    expect(structure(endpoint(extract(files), 'GET /x').response)).toEqual({ ok: 'boolean' });
    expect(errors(files)).toEqual({ error: 'string' });
  });

  it('include what the error middleware of the application sends', () => {
    expect(
      errors({
        'src/app.ts': `${HEAD}import { onError } from './errors';
app.get('/x', (req, res) => res.json({ ok: true }));
app.use(onError);`,
        'src/errors.ts': `export const onError = (err: Error, req: any, res: any, next: any) => res.status(500).json({ message: err.message });`,
      }),
    ).toEqual({ message: 'string' });
  });

  it('stay incomplete when one of them cannot be determined', () => {
    const { errorResponse } = endpoint(
      extract({
        'src/app.ts': `${HEAD}import { problem } from 'some-package';
app.get('/x', (req, res) => {
  if (!req.query.a) return res.status(400).json({ error: 'a is missing' });
  if (!req.query.b) return res.status(400).json(problem(req));
  res.json({ ok: true });
});`,
      }),
      'GET /x',
    );
    expect(errorResponse?.kind).toBe('union');
    expect(errorResponse?.options?.map((o) => o.kind).sort()).toEqual(['object', 'unknown']);
  });
});
