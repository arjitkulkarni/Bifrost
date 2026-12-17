import type { Change, Pair } from './run';

/**
 * Ordinary code in which the static type, or the first impression, says something else than what
 * happens at run time. Each pair once led to a wrong verdict or was written to rule one out.
 */

const PKG_API = '{ "name": "api", "dependencies": { "express": "^5.0.0" } }';
const PKG_WEB = '{ "name": "web" }';

/** Reads `name` and `email`, without any types. */
const READER = {
  'package.json': PKG_WEB,
  'src/user.ts': `export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  return user.name + ' ' + user.email;
}
`,
};

const USER = 'GET /api/users/:param';

const userApi = (handler: string, declarations = '') => ({
  'package.json': PKG_API,
  'src/app.ts': `import express from 'express';
interface User { id: string; name: string; email?: string; passwordHash?: string }
declare function load(id: string): Promise<User>;
${declarations}const app = express();
app.get('/api/users/:id', async (req, res) => {
${handler}});
`,
});

const typedApi = userApi('  res.json(await load(req.params.id));\n');
const renameName: Change = {
  title: 'renames a field',
  edits: { 'src/app.ts': [['id: string; name: string;', 'id: string; fullName: string;']] },
  expect: 'failed',
  fields: ['name'],
};
const renameUnread = (expect: Change['expect']): Change => ({
  title: 'renames a field',
  edits: { 'src/app.ts': [['id: string; name: string;', 'id: string; fullName: string;']] },
  expect,
});

export const producerTraps: Pair[] = [
  {
    name: 'field deleted from the loaded object',
    endpoint: USER,
    api: userApi('  const user = await load(req.params.id);\n  res.json(user);\n'),
    web: READER,
    reads: ['name', 'email'],
    changes: [
      {
        title: 'deletes a field that is read',
        edits: { 'src/app.ts': [['  res.json(user);', '  delete user.email;\n  res.json(user);']] },
        expect: 'failed',
        fields: ['email'],
      },
      {
        title: 'deletes the password, which nobody reads',
        edits: {
          'src/app.ts': [['  res.json(user);', '  delete user.passwordHash;\n  res.json(user);']],
        },
        expect: 'passed',
      },
      {
        title: 'deletes a field only for some callers',
        edits: {
          'src/app.ts': [
            ['  res.json(user);', "  if (req.query.mini) delete user['email'];\n  res.json(user);"],
          ],
        },
        // The type already said that the address may be missing.
        expect: 'passed',
      },
      {
        title: 'clears a field by assigning undefined',
        edits: {
          'src/app.ts': [['  res.json(user);', '  user.email = undefined;\n  res.json(user);']],
        },
        expect: 'failed',
        fields: ['email'],
      },
    ],
  },
  {
    name: 'field deleted inside a service and from every list entry',
    endpoint: 'GET /api/users',
    api: {
      'package.json': PKG_API,
      'src/service.ts': `export interface User { id: string; name: string; email?: string }
declare const rows: User[];
export async function listUsers(): Promise<User[]> {
  const users = [...rows];
  for (const user of users) {
    void user.id;
  }
  return users;
}
`,
      'src/app.ts': `import express from 'express';
import { listUsers } from './service';
const app = express();
app.get('/api/users', async (_req, res) => {
  res.json({ items: await listUsers() });
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/users.ts': `export const mails = () =>
  fetch('/api/users').then((r) => r.json()).then((body) => body.items.map((u) => u.email));
`,
    },
    reads: ['items', 'items.email'],
    changes: [
      {
        title: 'removes the address in a loop',
        edits: { 'src/service.ts': [['void user.id;', 'delete user.email;']] },
        expect: 'failed',
        fields: ['items.email'],
      },
      {
        title: 'removes the id in a loop',
        edits: { 'src/service.ts': [['void user.id;', 'delete (user as { id?: string }).id;']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'JavaScript object that is completed after it was created',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'app.js': `const express = require('express');
const app = express();
app.get('/api/users/:id', (req, res) => {
  const body = { id: req.params.id };
  body.name = 'Ada';
  if (req.query.full) {
    body.email = 'ada@example.com';
  }
  res.json(body);
});
`,
    },
    web: READER,
    reads: ['name', 'email'],
    changes: [
      {
        title: 'renames a field that is added later',
        edits: { 'app.js': [["body.name = 'Ada'", "body.fullName = 'Ada'"]] },
        expect: 'failed',
        fields: ['name'],
      },
      {
        title: 'adds one more field later',
        edits: { 'app.js': [["body.name = 'Ada';", "body.name = 'Ada';\n  body.age = 36;"]] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'JavaScript object that starts empty',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'app.js': `const express = require('express');
const app = express();
app.get('/api/users/:id', (req, res) => {
  const body = {};
  body.name = 'Ada';
  body.email = 'ada@example.com';
  res.json(body);
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'renames a field',
        edits: { 'app.js': [["body.name = 'Ada'", "body.fullName = 'Ada'"]] },
        expect: 'failed',
        fields: ['name'],
      },
      {
        title: 'merges the fields of an unknown object',
        edits: {
          'app.js': [["body.name = 'Ada';", 'Object.assign(body, require("@acme/people").get());']],
        },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'fields merged with Object.assign',
    endpoint: USER,
    api: userApi(
      `  const user = await load(req.params.id);
  Object.assign(user, { name: user.name.trim() });
  res.json(user);
`,
    ),
    web: READER,
    changes: [
      {
        title: 'renames a field',
        edits: {
          'src/app.ts': [
            ['name: string;', 'fullName: string;'],
            ['{ name: user.name.trim() }', '{ fullName: user.fullName.trim() }'],
          ],
        },
        expect: 'failed',
        fields: ['name'],
      },
    ],
  },
  {
    name: 'conditional spreads and computed booleans',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/api/users/:id', (req, res) => {
  const isAdmin = req.query.admin === '1';
  res.json({
    name: 'Ada',
    email: 'ada@example.com',
    ...(isAdmin && { internalId: 7 }),
    ...(isAdmin ? { roles: ['admin'] } : {}),
  });
});
`,
    },
    web: READER,
    reads: ['name', 'email'],
    changes: [
      {
        title: 'sends the address to administrators only',
        edits: {
          'src/app.ts': [
            ["    email: 'ada@example.com',\n", ''],
            ['{ internalId: 7 }', "{ internalId: 7, email: 'ada@example.com' }"],
          ],
        },
        expect: 'warning',
      },
      {
        title: 'drops what only administrators get',
        edits: { 'src/app.ts': [['    ...(isAdmin && { internalId: 7 }),\n', '']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'class instance with getters and private state',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
class User {
  #secret = 'x';
  constructor(public name: string, public email: string, private internal: number) {}
  get initials() { return this.name[0]; }
  greet() { return 'Hi ' + this.name + this.#secret + this.internal; }
}
const app = express();
app.get('/api/users/:id', (_req, res) => {
  res.json(new User('Ada', 'ada@example.com', 1));
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'turns a stored field into a getter, which JSON leaves out',
        edits: {
          'src/app.ts': [
            [
              'public name: string, public email: string',
              'private first: string, public email: string',
            ],
            ['get initials() { return this.name[0]; }', 'get name() { return this.first; }'],
          ],
        },
        expect: 'failed',
        fields: ['name'],
      },
    ],
  },
  {
    name: 'service behind a container that is not analysed',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/container.ts': `import { createContainer, asClass } from 'awilix';
import { UserService } from './userService';
export const container = createContainer();
container.register({ users: asClass(UserService) });
`,
      'src/userService.ts': `export class UserService {
  find(id: string) {
    return { id, name: 'Ada', email: 'ada@example.com' };
  }
}
`,
      'src/app.ts': `import express from 'express';
import { container } from './container';
const app = express();
app.get('/api/users/:id', (req, res) => {
  res.json(container.resolve('users').find(req.params.id));
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'renames the field in the service',
        edits: { 'src/userService.ts': [["name: 'Ada'", "fullName: 'Ada'"]] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'a status without a body',
    endpoint: USER,
    api: typedApi,
    web: READER,
    changes: [
      {
        title: 'answers 204 instead of sending the user',
        edits: { 'src/app.ts': [['res.json(await load(req.params.id))', 'res.status(204).end()']] },
        expect: 'failed',
      },
      {
        title: 'adds an early answer for cached requests',
        edits: {
          'src/app.ts': [
            [
              '  res.json(await',
              "  if (req.headers['if-none-match']) return res.status(304).end();\n  res.json(await",
            ],
          ],
        },
        expect: 'passed',
      },
    ],
  },
];

export const consumerTraps: Pair[] = [
  {
    name: 'computed member next to an ordinary read',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/table.ts': `const COLUMNS = ['name', 'email'];
export async function row(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  return [user.id, ...COLUMNS.map((column) => user[column])];
}
`,
    },
    reads: ['id'],
    changes: [renameUnread('unknown')],
  },
  {
    name: 'response given to a constructor next to an ordinary read',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/person.ts': `import { Person } from '@acme/domain';
export async function person(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  if (!user.id) return null;
  return new Person(user);
}
`,
    },
    changes: [renameUnread('unknown')],
  },
  {
    name: 'result of a thunk that a package runs',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/userSlice.js': `import { createAsyncThunk, createSlice } from '@reduxjs/toolkit';
export const loadUser = createAsyncThunk('user/load', async (id) => {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  console.log(user.id);
  return user;
});
export const slice = createSlice({
  name: 'user',
  initialState: {},
  extraReducers: (builder) =>
    builder.addCase(loadUser.fulfilled, (state, action) => {
      state.title = action.payload.name;
    }),
});
`,
    },
    changes: [renameUnread('unknown')],
  },
  {
    name: 'response kept as text in the browser storage',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/session.ts': `export async function signIn(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  localStorage.setItem('user', JSON.stringify(user));
  return user.id;
}
export const currentName = () => JSON.parse(localStorage.getItem('user') ?? '{}').name;
`,
    },
    changes: [renameUnread('unknown')],
  },
  {
    name: 'whole Response object parsed by a package',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/user.ts': `import { readJson } from '@acme/http';
export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await readJson(res);
  return user.name;
}
`,
    },
    changes: [renameUnread('unknown')],
  },
  {
    name: 'declared type with an untyped part',
    endpoint: 'GET /api/settings',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
interface Settings { id: string; ui: { theme: string; density: string } }
declare function load(): Promise<Settings>;
const app = express();
app.get('/api/settings', async (_req, res) => {
  res.json(await load());
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/settings.ts': `import { create } from 'zustand';
interface Settings { id: string; ui: any }
export const useSettings = create<{ settings: Settings | null }>(() => ({ settings: null }));
export async function loadSettings() {
  const res = await fetch('/api/settings');
  const settings = (await res.json()) as Settings;
  useSettings.setState({ settings });
}
`,
      'src/Shell.tsx': `import { useSettings } from './settings';
export function Shell() {
  const settings = useSettings((s) => s.settings);
  return <div data-theme={settings?.ui.theme} />;
}
`,
    },
    changes: [
      {
        title: 'renames a field inside the untyped part',
        edits: { 'src/app.ts': [['{ theme: string;', '{ colorScheme: string;']] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'field with the name of an array member',
    endpoint: 'GET /api/boxes/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
interface Box { id: string; length: number; width: number; sides: number[] }
declare function load(id: string): Promise<Box>;
const app = express();
app.get('/api/boxes/:id', async (req, res) => {
  res.json(await load(req.params.id));
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/box.ts': `export async function area(id: string) {
  const res = await fetch('/api/boxes/' + id);
  const box = await res.json();
  return box.sides.length > 0 ? box.length * box.width : 0;
}
`,
    },
    changes: [
      {
        title: 'renames the length',
        edits: { 'src/app.ts': [['; length: number', '; depth: number']] },
        expect: 'unknown',
      },
      {
        title: 'renames the id, which nobody reads',
        edits: { 'src/app.ts': [['{ id: string;', '{ key: string;']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'data and error taken from one body',
    endpoint: 'GET /api/report',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
declare function build(): Promise<{ rows: number[]; title: string }>;
const app = express();
app.get('/api/report', async (_req, res) => {
  try {
    res.json({ data: await build() });
  } catch (e) {
    res.status(500).json({ error: { message: 'Could not build the report', code: 'E_BUILD' } });
  }
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/report.ts': `export async function reportTitle() {
  const res = await fetch('/api/report');
  const body = await res.json();
  return body.data.title;
}
`,
    },
    reads: ['data', 'data.title'],
    changes: [
      {
        title: 'starts to handle the error body with destructuring',
        side: 'web',
        edits: {
          'src/report.ts': [
            ['const body = await', 'const { data, error } = await'],
            [
              'return body.data.title;',
              'if (error) throw new Error(error.message);\n  return data.title;',
            ],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'starts to show the error body without throwing',
        side: 'web',
        edits: {
          'src/report.ts': [
            [
              'return body.data.title;',
              "return body.error ? 'Failed: ' + body.error.code : body.data.title;",
            ],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'reads the error text before looking at the status',
        side: 'web',
        edits: {
          'src/report.ts': [
            [
              'return body.data.title;',
              'const text = body.error?.message;\n  if (text) alert(text);\n  return body.data?.title;',
            ],
          ],
        },
        // The endpoint does send this field, but only when it fails.
        expect: 'passed',
      },
      {
        title: 'starts to read a field that neither answer has',
        side: 'web',
        edits: { 'src/report.ts': [['body.data.title', 'body.data.headline']] },
        expect: 'failed',
        fields: ['data.headline'],
      },
    ],
  },
  {
    name: 'success flag that separates two kinds of body',
    endpoint: 'GET /api/quota',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/api/quota', (req, res) => {
  if (!req.headers.authorization) {
    return res.status(401).json({ success: false, reason: 'Sign in first' });
  }
  return res.json({ success: true, left: 12 });
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/quota.ts': `export async function quota() {
  const body = await (await fetch('/api/quota')).json();
  return body.left;
}
`,
    },
    reads: ['left'],
    changes: [
      {
        title: 'starts to explain why there is no quota',
        side: 'web',
        edits: {
          'src/quota.ts': [['return body.left;', 'return body.success ? body.left : body.reason;']],
        },
        expect: 'passed',
      },
      {
        title: 'renames the field of the successful answer',
        edits: { 'src/app.ts': [['left: 12', 'remaining: 12']] },
        expect: 'failed',
        fields: ['left'],
      },
    ],
  },
  {
    name: 'optional field of the consumer that the API stops sending',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/mail.ts': `interface User { id: string; name: string; email?: string }
export async function mailLink(id: string) {
  const res = await fetch('/api/users/' + id);
  const user: User = await res.json();
  return user.email ? 'mailto:' + user.email : undefined;
}
`,
    },
    changes: [
      {
        title: 'removes the field, whose absence both sides allowed',
        edits: { 'src/app.ts': [[' email?: string;', '']] },
        expect: 'warning',
      },
      {
        title: 'renames the field, so that it is sent but never found',
        edits: { 'src/app.ts': [[' email?: string;', ' mailAddress?: string;']] },
        expect: 'failed',
        fields: ['email'],
      },
      {
        title: 'always sends the field',
        edits: { 'src/app.ts': [[' email?: string;', ' email: string;']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'presence checks before the new and the old field',
    endpoint: USER,
    api: typedApi,
    web: {
      'package.json': PKG_WEB,
      'src/a.ts': `export async function a(id: string) {
  const user = await (await fetch('/api/users/' + id)).json();
  return 'fullName' in user ? user.fullName : user.name;
}
`,
      'src/b.ts': `export async function b(id: string) {
  const user = await (await fetch('/api/users/' + id)).json();
  return user.fullName ? user.fullName.trim() : user.name.trim();
}
`,
      'src/c.ts': `export async function c(id: string) {
  const { name, fullName = name } = await (await fetch('/api/users/' + id)).json();
  return fullName;
}
`,
      'src/d.ts': `export async function d(id: string) {
  const user = await (await fetch('/api/users/' + id)).json();
  if (user.fullName !== undefined) return user.fullName;
  return user.name;
}
`,
    },
    changes: [
      {
        title: 'renames the name as announced',
        edits: { 'src/app.ts': [['id: string; name: string;', 'id: string; fullName: string;']] },
        expect: 'passed',
      },
      {
        title: 'renames the name to something else',
        edits: { 'src/app.ts': [['id: string; name: string;', 'id: string; title: string;']] },
        expect: 'failed',
        fields: ['name'],
      },
    ],
  },
  {
    name: 'one type for two endpoints of different size',
    endpoint: 'GET /api/articles',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
interface Article { id: string; title: string; body: string }
declare const all: Article[];
const app = express();
app.get('/api/articles', (_req, res) => {
  res.json(all.map(({ id, title }) => ({ id, title })));
});
app.get('/api/articles/:id', (req, res) => {
  res.json(all.find((a) => a.id === req.params.id));
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/articles.ts': `export interface Article { id: string; title: string; body?: string }
const get = async <T,>(path: string): Promise<T> => (await fetch(path)).json();
export const list = () => get<Article[]>('/api/articles');
export const one = (id: string) => get<Article>('/api/articles/' + id);
`,
      'src/pages.ts': `import { list, one } from './articles';
export const titles = async () => (await list()).map((a) => a.title);
export const text = async (id: string) => (await one(id)).body;
`,
    },
    reads: ['title'],
    changes: [
      {
        title: 'renames the body, which the list never had',
        edits: { 'src/app.ts': [['body: string', 'content: string']] },
        expect: 'passed',
      },
      {
        title: 'renames the body of the single article',
        endpoint: 'GET /api/articles/:param',
        edits: { 'src/app.ts': [['body: string', 'content: string']] },
        expect: 'failed',
        fields: ['body'],
      },
    ],
  },
  {
    name: 'server code that uses the shared type for something else',
    endpoint: 'GET /api/accounts/:param',
    api: {
      'package.json': '{ "name": "root", "workspaces": ["apps/*", "packages/*"] }',
      'packages/types/package.json': '{ "name": "@acme/types", "main": "src/index.ts" }',
      'packages/types/src/index.ts': `export interface Account { id: string; title: string; taxId?: string }
`,
      'apps/api/package.json': '{ "name": "@acme/api" }',
      'apps/api/src/main.ts': `import express from 'express';
import type { Account } from '@acme/types';
import { report } from './tax';
declare function load(id: string): Promise<Account>;
const app = express();
app.get('/api/accounts/:id', async (req, res) => {
  const account = await load(req.params.id);
  report(account);
  res.json(account);
});
`,
      'apps/api/src/tax.ts': `import type { Account } from '@acme/types';
export function report(account: Account) {
  console.log(account.taxId);
}
`,
      'apps/web/package.json': '{ "name": "@acme/web" }',
      'apps/web/src/account.ts': `import type { Account } from '@acme/types';
export async function heading(id: string) {
  const res = await fetch('/api/accounts/' + id);
  const account = (await res.json()) as Account;
  return account.title;
}
`,
    },
    reads: ['title'],
    changes: [
      {
        title: 'keeps the tax number on the server',
        edits: {
          'apps/api/src/main.ts': [
            [
              '  res.json(account);',
              '  const { taxId, ...visible } = account;\n  res.json(visible);',
            ],
          ],
        },
        expect: 'passed',
      },
    ],
  },
];
