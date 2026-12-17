import type { Change, Pair } from './run';

/**
 * Pull requests in the order in which teams really roll out a change: the consumer learns the new
 * field first, the API switches, the consumer drops the old one. And the near misses, where the
 * code only looks prepared.
 */

const PKG_WEB = '{ "name": "web" }';
const PKG_API = '{ "name": "api", "dependencies": { "express": "^5.0.0" } }';
const USER = 'GET /api/users/:param';

const userApi = (fields: string, body = 'user') => ({
  'package.json': PKG_API,
  'src/app.ts': `import express from 'express';
interface User { ${fields} }
declare function load(id: string): Promise<User>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  res.json(${body});
});
`,
});

const web = (code: string) => ({ 'package.json': PKG_WEB, 'src/user.ts': code });
const reader = (body: string) =>
  web(`export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
${body}}
`);

const replace = (
  title: string,
  from: string,
  to: string,
  expect: Change['expect'],
  fields?: string[],
): Change => ({
  title,
  edits: { 'src/app.ts': [[from, to]] },
  expect,
  ...(fields ? { fields } : {}),
});
const webEdit = (
  title: string,
  from: string,
  to: string,
  expect: Change['expect'],
  fields?: string[],
): Change => ({
  title,
  side: 'web',
  edits: { 'src/user.ts': [[from, to]] },
  expect,
  ...(fields ? { fields } : {}),
});

const FULL = 'id: string; name: string; email: string';

export const rollouts: Pair[] = [
  {
    name: 'consumer that prefers the new field',
    endpoint: USER,
    api: userApi(FULL),
    web: reader('  return user.name;\n'),
    reads: ['name'],
    changes: [
      webEdit('prepares for the rename', 'user.name', 'user.fullName ?? user.name', 'passed'),
      webEdit(
        'prepares with a check',
        'return user.name',
        "return 'fullName' in user ? user.fullName : user.name",
        'passed',
      ),
      webEdit(
        'prepares with an early return',
        'return user.name',
        'if (user.fullName) return user.fullName;\n  return user.name',
        'passed',
      ),
      webEdit('uses the new field too early', 'user.name', 'user.fullName', 'failed', ['fullName']),
      webEdit(
        'uses the new field too early, behind a default text',
        'user.name',
        "user.fullName ?? 'nobody'",
        'failed',
        ['fullName'],
      ),
      webEdit('mistypes both fields', 'user.name', 'user.fullName ?? user.nmae', 'failed', [
        'fullName',
        'nmae',
      ]),
    ],
  },
  {
    name: 'prepared in one place and forgotten in another',
    endpoint: USER,
    api: userApi(FULL),
    web: {
      'package.json': PKG_WEB,
      'src/api.ts': `export const getUser = (id: string) => fetch('/api/users/' + id).then((r) => r.json());
`,
      'src/title.ts': `import { getUser } from './api';
export const title = async (id: string) => {
  const user = await getUser(id);
  return user.fullName ?? user.name;
};
`,
      'src/mail.ts': `import { getUser } from './api';
export const greeting = async (id: string) => 'Hello ' + (await getUser(id)).name;
`,
    },
    changes: [
      {
        ...replace('renames the field', ' name: string', ' fullName: string', 'failed', ['name']),
        cites: ['src/mail.ts'],
      },
      replace('sends both fields', ' name: string', ' name: string; fullName: string', 'passed'),
    ],
  },
  {
    name: 'check of the parent that does not cover the child',
    endpoint: USER,
    api: userApi('id: string; name: string; profile: { name: string }'),
    web: reader('  return user.profile ? user.profile.name : user.name;\n'),
    changes: [
      replace(
        'renames the child',
        'profile: { name: string }',
        'profile: { fullName: string }',
        'failed',
        ['profile.name'],
      ),
      replace('drops the parent', '; profile: { name: string }', '', 'warning'),
    ],
  },
  {
    name: 'nickname before name',
    endpoint: USER,
    api: userApi('id: string; name: string; nickname?: string'),
    web: reader('  return user.nickname || user.name;\n'),
    changes: [
      replace(
        'drops the name, which is needed whenever there is no nickname',
        ' name: string;',
        '',
        'failed',
        ['name'],
      ),
      replace('drops the nickname, which was optional', '; nickname?: string', '', 'warning'),
      replace('renames the nickname', 'nickname?: string', 'nickName?: string', 'warning'),
    ],
  },
  {
    name: 'nickname that is null for most users',
    endpoint: USER,
    api: userApi('id: string; name: string; nickname: string | null'),
    web: reader('  return user.nickname ?? user.name;\n'),
    changes: [
      replace('drops the name', ' name: string;', '', 'failed', ['name']),
      replace('adds a field', 'id: string;', 'id: string; age: number;', 'passed'),
    ],
  },
  {
    name: 'flags that choose between fields',
    endpoint: USER,
    api: userApi(
      'id: string; name: string; isActive: boolean; isAdmin: boolean; lockReason: string; isGone: boolean; plan: string; price: number; quota: number',
    ),
    web: reader(`  if (user.isGone) return 'gone';
  const label = user.isActive ? user.name : user.lockReason;
  const limit = user.plan === 'paid' ? user.price : user.quota;
  return [label, limit, user.isAdmin && 'admin'].join();
`),
    changes: [
      replace('drops the field of the other branch', ' lockReason: string;', '', 'failed', [
        'lockReason',
      ]),
      replace('drops the flag', ' isActive: boolean;', '', 'failed', ['isActive']),
      replace('drops the flag of the early return', ' isGone: boolean;', '', 'failed', ['isGone']),
      replace('drops the flag of the guard', ' isAdmin: boolean;', '', 'failed', ['isAdmin']),
      replace('renames the compared field', ' plan: string', ' tier: string', 'failed', ['plan']),
      replace('drops the field of the first branch', ' price: number;', '', 'failed', ['price']),
    ],
  },
  {
    name: 'guard without an alternative',
    endpoint: USER,
    api: userApi(FULL),
    web: reader("  return user.email && 'mailto:' + user.email;\n"),
    changes: [
      replace('drops the address', '; email: string', '', 'failed', ['email']),
      replace('makes the address optional', 'email: string', 'email?: string', 'passed'),
    ],
  },
  {
    name: 'flag in the body that says whether there is data',
    endpoint: 'GET /api/quota',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/api/quota', (req, res) => {
  if (!req.headers.authorization) return res.status(401).json({ success: false, reason: 'login' });
  return res.json({ success: true, data: { left: 3, limit: 10 } });
});
`,
    },
    web: web(`export async function quota() {
  const body = await (await fetch('/api/quota')).json();
  if (!body.success) return body.reason;
  return body.data.left;
}
`),
    reads: ['data', 'data.left', 'success'],
    changes: [
      replace('renames the number', 'left: 3', 'remaining: 3', 'failed', ['data.left']),
      replace(
        'renames the reason of the failure',
        "reason: 'login'",
        "message: 'login'",
        'failed',
        ['reason'],
      ),
      replace(
        'adds a hint to the failure',
        "reason: 'login'",
        "reason: 'login', hint: 'token'",
        'passed',
      ),
      replace('adds a field', 'limit: 10', 'limit: 10, used: 7', 'passed'),
      webEdit(
        'also shows when to come back',
        'return body.reason;',
        'return body.reason + body.retryAfter;',
        'warning',
      ),
      webEdit(
        'shows another field of the failure',
        'return body.reason;',
        'return body.reason ?? body.retryAfter;',
        'passed',
      ),
    ],
  },
  {
    name: 'text of the error middleware read without looking at the status',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express, { type NextFunction, type Request, type Response } from 'express';
const app = express();
app.get('/api/users/:id', (req, res) => { res.json({ id: req.params.id, name: 'Ada' }); });
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  res.status(500).json({ message: err.message });
});
`,
    },
    web: web(`export async function load(id: string) {
  const { id: key, name } = await fetch('/api/users/' + id).then((r) => r.json());
  return { key, name };
}
`),
    changes: [
      webEdit(
        'shows what went wrong',
        'const { id: key, name }',
        'const { id: key, message, name }',
        'passed',
      ),
      webEdit(
        'reads a field that nobody sends',
        'id: key, name }',
        'id: key, name, phone }',
        'failed',
        ['phone'],
      ),
    ],
  },
  {
    name: 'error text shown by a shared client',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
import { onError } from './errors';
import { users } from './users';
const app = express();
app.use('/api/users', users);
app.use(onError);
`,
      'src/users.ts': `import { Router } from 'express';
export const users = Router();
users.get('/:id', (req, res) => { res.json({ id: req.params.id, name: 'Ada' }); });
`,
      'src/errors.ts': `import type { ErrorRequestHandler } from 'express';
export const onError: ErrorRequestHandler = (err, _req, res, _next) => {
  res.status(err.status ?? 500).json({ message: err.message, code: 'E_FAILED' });
};
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/http.ts': `export async function get<T>(path: string): Promise<T> {
  const res = await fetch('/api' + path);
  const body = await res.json();
  if (!res.ok) throw new Error(body.message);
  return body as T;
}
`,
      'src/user.ts': `import { get } from './http';
export const label = async (id: string) => (await get<{ name: string }>('/users/' + id)).name;
`,
    },
    reads: ['name'],
    changes: [
      {
        title: 'renames the error text',
        edits: { 'src/errors.ts': [['message:', 'error:']] },
        expect: 'failed',
        fields: ['message'],
        cites: ['src/http.ts'],
      },
      {
        title: 'drops an error field that nobody reads',
        edits: { 'src/errors.ts': [[", code: 'E_FAILED'", '']] },
        expect: 'none',
      },
      {
        title: 'answers missing users itself, with the same field',
        edits: {
          'src/users.ts': [
            [
              'res.json({ id',
              "if (req.params.id === '0') { res.status(404).json({ message: 'nobody' }); return; } res.json({ id",
            ],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'delegates error answers to a package',
        edits: {
          'src/app.ts': [
            ["import { onError } from './errors';", "import { onError } from '@acme/errors';"],
          ],
          'src/errors.ts': null,
        },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'key names converted on arrival',
    endpoint: USER,
    api: userApi('id: string; first_name: string; last_name: string'),
    web: {
      'package.json': '{ "name": "web", "dependencies": { "axios": "^1", "humps": "^2" } }',
      'src/http.ts': `import axios from 'axios';
import { camelizeKeys } from 'humps';
export const http = axios.create({ baseURL: '/api' });
http.interceptors.response.use((res) => ({ ...res, data: camelizeKeys(res.data) }));
`,
      'src/user.ts': `import { http } from './http';
export async function label(id: string) {
  const { data } = await http.get('/users/' + id);
  return data.firstName;
}
`,
    },
    changes: [
      webEdit(
        'adds the last name',
        'data.firstName',
        "data.firstName + ' ' + data.lastName",
        'unknown',
      ),
      replace('renames the first name', 'first_name', 'given_name', 'unknown'),
      replace('adds a field', 'last_name: string', 'last_name: string; title: string', 'passed'),
    ],
  },
  {
    name: 'envelope removed by an interceptor',
    endpoint: USER,
    api: userApi(FULL, '{ code: 0, data: user }'),
    web: {
      'package.json': '{ "name": "web", "dependencies": { "axios": "^1" } }',
      'src/http.ts': `import axios from 'axios';
const http = axios.create({ baseURL: '/api' });
http.interceptors.response.use(
  (res) => res.data.data,
  (error) => Promise.reject(error),
);
export default http;
`,
      'src/user.ts': `import http from './http';
interface User { id: string; name: string }
export async function label(id: string) {
  const user = await http.get<unknown, User>(\`/users/\${id}\`);
  return user.name;
}
`,
    },
    reads: ['data', 'data.name'],
    changes: [
      replace('renames the field', ' name: string', ' fullName: string', 'failed', ['data.name']),
      replace('removes the envelope', '{ code: 0, data: user }', 'user', 'failed', ['data']),
      replace('drops a field that the type does not list', '; email: string', '', 'passed'),
    ],
  },
  {
    name: 'copy changed for another purpose',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
interface User { id: string; name: string; email?: string }
declare function load(id: string): Promise<User>;
declare function audit(entry: object): void;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  const entry = { ...user };
  audit(entry);
  res.json(user);
  audit(user);
});
`,
    },
    web: reader('  return user.email;\n'),
    reads: ['email'],
    changes: [
      replace(
        'keeps the address out of the log',
        'audit(entry);',
        'delete entry.email;\n  audit(entry);',
        'passed',
      ),
      replace(
        'clears the address after sending it',
        '  audit(user);',
        '  delete user.email;\n  audit(user);',
        'passed',
      ),
      replace(
        'clears the address before sending it',
        '  res.json(user);',
        '  delete user.email;\n  res.json(user);',
        'failed',
        ['email'],
      ),
      replace(
        'clears the address for guests',
        '  res.json(user);',
        '  if (!req.headers.authorization) delete user.email;\n  res.json(user);',
        'passed',
      ),
    ],
  },
  {
    name: 'JavaScript response filled in a loop',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/app.js': `const express = require('express');
const { find } = require('./db');
const app = express();
const PUBLIC = ['id', 'name'];
app.get('/api/users/:id', async (req, res) => {
  const row = await find(req.params.id);
  const body = {};
  for (const key of PUBLIC) body[key] = row[key];
  res.json(body);
});
`,
      'src/db.js': `exports.find = async (id) => ({ id, name: 'Ada', email: 'ada@example.com' });
`,
    },
    web: reader('  return user.name;\n'),
    changes: [
      {
        title: 'stops sending the name',
        edits: { 'src/app.js': [["['id', 'name']", "['id']"]] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'JavaScript list filled in a loop',
    endpoint: 'GET /api/users',
    api: {
      'package.json': PKG_API,
      'src/app.js': `const express = require('express');
const { rows } = require('./db');
const app = express();
app.get('/api/users', async (req, res) => {
  const out = [];
  for (const row of await rows()) out.push({ id: row.id, name: row.name });
  res.json(out);
});
`,
      'src/db.js': `exports.rows = async () => [{ id: 1, name: 'Ada' }];
`,
    },
    web: web(`export const names = () =>
  fetch('/api/users').then((r) => r.json()).then((users) => users.map((u) => u.name));
`),
    reads: ['name'],
    changes: [
      {
        title: 'renames the name',
        edits: { 'src/app.js': [['name: row.name', 'fullName: row.name']] },
        expect: 'failed',
        fields: ['name'],
      },
      {
        title: 'adds a field',
        edits: { 'src/app.js': [['name: row.name', 'name: row.name, active: true']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'both sides of one repository changed together',
    endpoint: USER,
    api: {
      ...userApi(FULL),
      'web/user.ts': `export async function label(id: string) {
  const user = await fetch('/api/users/' + id).then((r) => r.json());
  return user.name;
}
`,
    },
    reads: ['name'],
    changes: [
      {
        title: 'renames the field on both sides',
        edits: {
          'src/app.ts': [[' name: string', ' fullName: string']],
          'web/user.ts': [['user.name', 'user.fullName']],
        },
        expect: 'passed',
      },
      replace('renames the field on one side', ' name: string', ' fullName: string', 'failed', [
        'name',
      ]),
    ],
  },
  {
    name: 'response exported from a module',
    endpoint: 'GET /api/config',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/api/config', (_req, res) => { res.json({ theme: 'dark', locale: 'en' }); });
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/config.ts': `export const config = await (await fetch('/api/config')).json();
`,
      'src/start.ts': `import { config as settings } from './config';
document.documentElement.lang = settings.locale;
`,
    },
    reads: ['locale'],
    changes: [
      replace('renames the locale', 'locale:', 'language:', 'failed', ['locale']),
      replace('renames the theme', 'theme:', 'colorScheme:', 'passed'),
    ],
  },
];
