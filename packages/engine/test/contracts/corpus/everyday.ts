import type { Change, Pair } from './run';

/**
 * Idioms that real front ends and back ends are full of: helpers that run a callback, fields that
 * are destructured away, flags that describe an order rather than a request, schema validation.
 */

const PKG_API = '{ "name": "api", "dependencies": { "express": "^5.0.0" } }';
const PKG_WEB = '{ "name": "web" }';
const USER = 'GET /api/users/:param';
const LIST = 'GET /api/users';

const api = (handlers: string, types = '') => ({
  'package.json': PKG_API,
  'src/app.ts': `import express from 'express';
${types}const app = express();
${handlers}`,
});

const USER_API = api(
  `app.get('/api/users/:id', async (req, res) => { res.json(await load(req.params.id)); });
app.get('/api/users', async (_req, res) => { res.json(await all()); });
`,
  `interface User { id: string; name: string; email: string; passwordHash: string }
declare function load(id: string): Promise<User>;
declare function all(): Promise<User[]>;
`,
);

const rename = (from: string, expect: Change['expect'], fields?: string[]): Change => ({
  title: `renames ${from}`,
  edits: { 'src/app.ts': [[`${from}: string;`, `${from}2: string;`]] },
  expect,
  ...(fields ? { fields } : {}),
});
const drop = (field: string, expect: Change['expect'], fields?: string[]): Change => ({
  title: `stops sending ${field}`,
  edits: { 'src/app.ts': [[` ${field}: string`, '']] },
  expect,
  ...(fields ? { fields } : {}),
});

const CLIENT = `export async function getUser(id: string) {
  const res = await fetch('/api/users/' + id);
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}
`;

const web = (files: Record<string, string>) => ({ 'package.json': PKG_WEB, ...files });

export const everydayConsumers: Pair[] = [
  {
    name: 'field that is taken out of the object on purpose',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/user.ts': `${CLIENT}export async function safeUser(id: string) {
  const { passwordHash, ...safe } = await getUser(id);
  return safe.name + safe.email;
}
`,
    }),
    reads: ['name', 'email'],
    changes: [drop('passwordHash', 'passed'), rename('name', 'failed', ['name'])],
  },
  {
    name: 'request that runs inside a local retry helper',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/retry.ts': `export async function retry<T>(run: () => Promise<T>, times = 3): Promise<T> {
  for (let i = 1; ; i++) {
    try {
      return await run();
    } catch (error) {
      if (i >= times) throw error;
    }
  }
}
`,
      'src/user.ts': `import { retry } from './retry';
${CLIENT}export async function label(id: string) {
  const user = await retry(() => getUser(id));
  return user.name;
}
`,
    }),
    reads: ['name'],
    changes: [rename('name', 'failed', ['name']), drop('passwordHash', 'passed')],
  },
  {
    name: 'own hook that loads whatever it is given',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/useAsync.ts': `import { useEffect, useState } from 'react';
export function useAsync(load, deps) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  useEffect(() => {
    load().then(setData).catch(setError);
  }, deps);
  return { data, error, isLoading: !data && !error };
}
`,
      'src/api.ts': CLIENT,
      'src/Profile.tsx': `import { getUser } from './api';
import { useAsync } from './useAsync';
export function Profile({ id }) {
  const { data: user, error, isLoading } = useAsync(() => getUser(id), [id]);
  if (isLoading) return <p>Loading</p>;
  if (error) return <p>{error.message}</p>;
  return <h1>{user.name}</h1>;
}
`,
    }),
    reads: ['name'],
    changes: [rename('name', 'failed', ['name']), drop('passwordHash', 'passed')],
  },
  {
    name: 'table that prints every property it finds',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/table.ts': `${CLIENT}export async function rows(id: string) {
  const user = await getUser(id);
  const out: string[] = [];
  for (const key in user) out.push(key + ': ' + user[key]);
  return out;
}
`,
    }),
    changes: [rename('name', 'unknown')],
  },
  {
    name: 'entries of the object',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/table.ts': `${CLIENT}export const rows = async (id: string) =>
  Object.entries(await getUser(id)).map(([key, value]) => key + value);
`,
    }),
    changes: [rename('name', 'unknown')],
  },
  {
    name: 'state of an order that happens to be called failed',
    endpoint: 'GET /api/orders/:param',
    api: api(
      `app.get('/api/orders/:id', async (req, res) => { res.json(await order(req.params.id)); });
`,
      `interface Order { id: string; status: 'open' | 'failed'; failureReason: string; total: number }
declare function order(id: string): Promise<Order>;
`,
    ),
    web: web({
      'src/order.ts': `export async function describe(id: string) {
  const order = await fetch('/api/orders/' + id).then((r) => r.json());
  if (order.status === 'failed') return 'Failed: ' + order.failureReason;
  return 'Total ' + order.total;
}
`,
    }),
    changes: [
      {
        title: 'renames the reason',
        edits: { 'src/app.ts': [['failureReason: string', 'reason: string']] },
        expect: 'failed',
        fields: ['failureReason'],
      },
      {
        title: 'renames the total',
        edits: { 'src/app.ts': [['total: number', 'amount: number']] },
        expect: 'failed',
        fields: ['total'],
      },
    ],
  },
  {
    name: 'job with an error field in a successful response',
    endpoint: 'GET /api/jobs/:param',
    api: api(
      `app.get('/api/jobs/:id', async (req, res) => { res.json(await job(req.params.id)); });
`,
      `interface Job { id: string; error: { text: string; code: number } | null; progress: number }
declare function job(id: string): Promise<Job>;
`,
    ),
    web: web({
      'src/job.ts': `export async function describe(id: string) {
  const job = await fetch('/api/jobs/' + id).then((r) => r.json());
  if (job.error) return job.error.text + ' at ' + job.progress;
  return 'running';
}
`,
    }),
    changes: [
      {
        title: 'renames the error',
        edits: { 'src/app.ts': [['error: {', 'failure: {']] },
        expect: 'failed',
        fields: ['error'],
      },
      {
        title: 'renames the text inside the error',
        edits: { 'src/app.ts': [['text: string', 'message: string']] },
        expect: 'failed',
        fields: ['error.text'],
      },
      {
        title: 'renames the progress',
        edits: { 'src/app.ts': [['progress: number', 'percent: number']] },
        expect: 'failed',
        fields: ['progress'],
      },
    ],
  },
  {
    name: 'list turned into an index by id',
    endpoint: LIST,
    api: USER_API,
    web: web({
      'src/index.js': `export async function nameOf(id) {
  const users = await fetch('/api/users').then((r) => r.json());
  const byId = users.reduce((all, user) => ({ ...all, [user.id]: user }), {});
  return byId[id].name;
}
`,
    }),
    changes: [rename('name', 'unknown'), rename('id', 'failed', ['id'])],
  },
  {
    name: 'list collected page by page',
    endpoint: LIST,
    api: USER_API,
    web: web({
      'src/all.js': `export async function names() {
  const found = [];
  for (let page = 1; page < 5; page++) {
    const users = await fetch(\`/api/users?page=\${page}\`).then((r) => r.json());
    for (const user of users) found.push(user);
  }
  return found.map((user) => user.name);
}
`,
    }),
    reads: ['name'],
    changes: [rename('name', 'failed', ['name']), drop('passwordHash', 'passed')],
  },
  {
    name: 'many requests awaited together',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/many.ts': `${CLIENT}export async function names(ids: string[]) {
  const users = await Promise.all(ids.map((id) => getUser(id)));
  return users.map(({ name }) => name).join(', ');
}
export async function settled(ids: string[]) {
  const results = await Promise.allSettled([getUser(ids[0]), getUser(ids[1])]);
  return results[0].status === 'fulfilled' ? results[0].value.email : '';
}
`,
    }),
    reads: ['name', 'email'],
    changes: [
      rename('name', 'failed', ['name']),
      rename('email', 'failed', ['email']),
      drop('passwordHash', 'passed'),
    ],
  },
  {
    name: 'text of the response parsed by a package',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/user.ts': `import superjson from 'superjson';
export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = superjson.parse(await res.text());
  return user.name;
}
`,
    }),
    changes: [rename('name', 'unknown')],
  },
  {
    name: 'text of the response parsed as JSON',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/user.ts': `export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const text = await res.text();
  if (!text) return '';
  return JSON.parse(text).name;
}
`,
    }),
    reads: ['name'],
    changes: [rename('name', 'failed', ['name']), drop('email', 'passed')],
  },
  {
    name: 'axios instance whose interceptor unwraps the body',
    endpoint: USER,
    api: USER_API,
    web: {
      'package.json': '{ "name": "web", "dependencies": { "axios": "^1.0.0" } }',
      'src/http.js': `import axios from 'axios';
export const http = axios.create({ baseURL: '/api' });
http.interceptors.response.use((response) => response.data);
`,
      'src/user.js': `import { http } from './http';
export async function label(id) {
  const user = await http.get('/users/' + id);
  return user.name;
}
`,
    },
    changes: [rename('name', 'failed', ['name']), drop('email', 'passed')],
  },
  {
    name: 'promise read with the use hook',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/Profile.tsx': `import { use } from 'react';
${CLIENT}export function Profile({ id }: { id: string }) {
  const user = use(getUser(id));
  return <h1>{user.name}</h1>;
}
`,
    }),
    reads: ['name'],
    changes: [rename('name', 'failed', ['name']), drop('email', 'passed')],
  },
  {
    name: 'class component',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/Card.jsx': `import React from 'react';
export class Card extends React.Component {
  state = { user: null };
  async componentDidMount() {
    const res = await fetch('/api/users/' + this.props.id);
    this.setState({ user: await res.json() });
  }
  render() {
    return this.state.user ? <h1>{this.state.user.name}</h1> : null;
  }
}
`,
    }),
    changes: [rename('name', 'unknown')],
  },
  {
    name: 'schema that rejects a response without one of its fields',
    endpoint: USER,
    api: USER_API,
    web: {
      'package.json': '{ "name": "web", "dependencies": { "zod": "^4.0.0" } }',
      'src/user.ts': `import { z } from 'zod';
const User = z.object({ id: z.string(), name: z.string(), email: z.string().email() });
export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  return User.parse(await res.json()).name;
}
`,
    },
    changes: [
      rename('name', 'failed', ['name']),
      // Nobody reads the address, but parse() throws without it.
      rename('email', 'failed', ['email']),
      drop('passwordHash', 'passed'),
    ],
  },
  {
    name: 'schema with fields that may be missing',
    endpoint: USER,
    api: USER_API,
    web: {
      'package.json': '{ "name": "web", "dependencies": { "zod": "^4.0.0" } }',
      'src/schema.ts': `import { z } from 'zod';
export const User = z.object({
  id: z.string(),
  name: z.string(),
  email: z.string().optional(),
});
export type User = z.infer<typeof User>;
`,
      'src/user.ts': `import { User } from './schema';
export async function load(id: string) {
  const parsed = User.safeParse(await fetch('/api/users/' + id).then((r) => r.json()));
  if (!parsed.success) return null;
  return { title: parsed.data.name, key: parsed.data.id };
}
`,
    },
    changes: [rename('name', 'failed', ['name']), rename('email', 'passed')],
  },
  {
    name: 'nested destructuring in the parameter of a callback',
    endpoint: 'GET /api/session',
    api: api(
      `app.get('/api/session', (_req, res) => {
  res.json({ user: { profile: { name: 'Ada' }, id: 1 }, token: 'x' });
});
`,
    ),
    web: web({
      'src/session.js': `fetch('/api/session')
  .then((r) => r.json())
  .then(({ user: { profile: { name } = {} }, token: secret }) => start(name, secret));
function start(name, secret) {
  document.title = name + secret.length;
}
`,
    }),
    changes: [
      {
        title: 'moves the name out of the profile',
        edits: { 'src/app.ts': [["profile: { name: 'Ada' }", "name: 'Ada'"]] },
        expect: 'failed',
        fields: ['user.profile'],
      },
      {
        title: 'removes the id',
        edits: { 'src/app.ts': [[', id: 1', '']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'generator that receives the response from a saga',
    endpoint: USER,
    api: USER_API,
    web: web({
      'src/saga.js': `import { call, put } from 'redux-saga/effects';
const getUser = (id) => fetch('/api/users/' + id).then((r) => r.json());
export function* loadUser({ id }) {
  const user = yield call(getUser, id);
  yield put({ type: 'loaded', name: user.name });
}
`,
    }),
    changes: [rename('name', 'unknown')],
  },
];

export const everydayProducers: Pair[] = [
  {
    name: 'prefix of a versioned API',
    endpoint: 'GET /api/v1/users/:param',
    api: {
      'package.json': PKG_API,
      'src/users.ts': `import { Router } from 'express';
export const users = Router();
users.get('/:id', (req, res) => { res.json({ id: req.params.id, name: 'Ada' }); });
`,
      'src/app.ts': `import express from 'express';
import { users } from './users';
const app = express();
app.use('/api/v1/users', users);
`,
    },
    web: web({
      'src/user.ts': `export const name = (id: string) =>
  fetch(\`/api/v1/users/\${id}\`).then((r) => r.json()).then((u) => u.name);
`,
    }),
    reads: ['name'],
    changes: [
      {
        title: 'moves the router to the next version',
        edits: { 'src/app.ts': [['/api/v1/users', '/api/v2/users']] },
        expect: 'failed',
      },
      {
        title: 'adds the next version next to it',
        edits: {
          'src/app.ts': [
            [
              "app.use('/api/v1/users', users);",
              "app.use(['/api/v1/users', '/api/v2/users'], users);",
            ],
          ],
        },
        expect: 'none',
      },
      {
        title: 'renames the parameter of the route',
        edits: {
          'src/users.ts': [
            [
              "'/:id', (req, res) => { res.json({ id: req.params.id",
              "'/:userId', (req, res) => { res.json({ id: req.params.userId",
            ],
          ],
        },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'field overwritten with undefined in a spread',
    endpoint: USER,
    api: api(
      `app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  res.json({ ...user });
});
`,
      `interface User { id: string; name: string; email: string }
declare function load(id: string): Promise<User>;
`,
    ),
    web: web({
      'src/user.ts': `export const mail = (id: string) =>
  fetch('/api/users/' + id).then((r) => r.json()).then((u) => u.email);
`,
    }),
    reads: ['email'],
    changes: [
      {
        title: 'hides the address',
        edits: { 'src/app.ts': [['{ ...user }', '{ ...user, email: undefined }']] },
        expect: 'failed',
        fields: ['email'],
      },
      {
        title: 'hides the name',
        edits: { 'src/app.ts': [['{ ...user }', '{ ...user, name: undefined }']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'helper that strips secrets in place',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/strip.ts': `export function strip(user: { passwordHash?: string; phone?: string }) {
  if (!user) return;
  delete user.passwordHash;
}
`,
      'src/app.ts': `import express from 'express';
import { strip } from './strip';
interface User { id: string; passwordHash?: string; phone?: string }
declare function load(id: string): Promise<User>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  strip(user);
  return res.json(user);
});
`,
    },
    web: web({
      'src/user.ts': `export const phone = (id: string) =>
  fetch('/api/users/' + id).then((r) => r.json()).then((u) => u.phone);
`,
    }),
    reads: ['phone'],
    changes: [
      {
        title: 'strips the phone number as well',
        edits: {
          'src/strip.ts': [
            ['delete user.passwordHash;', 'delete user.passwordHash;\n  delete user.phone;'],
          ],
        },
        expect: 'failed',
        fields: ['phone'],
      },
    ],
  },
  {
    name: 'different answers for administrators',
    endpoint: USER,
    api: api(
      `app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  if (req.query.public) {
    void user.id;
    return res.json({ id: user.id, name: user.name, email: '' });
  }
  return res.json(user);
});
`,
      `interface User { id: string; name: string; email: string }
declare function load(id: string): Promise<User>;
`,
    ),
    web: web({
      'src/user.ts': `export const mail = (id: string) =>
  fetch('/api/users/' + id).then((r) => r.json()).then((u) => u.email);
`,
    }),
    reads: ['email'],
    changes: [
      {
        title: 'leaves the address out of the public answer',
        edits: { 'src/app.ts': [[", email: '' }", ' }']] },
        expect: 'warning',
      },
      {
        title: 'changes the loaded object in the branch that does not send it',
        edits: { 'src/app.ts': [['void user.id;', 'delete (user as Partial<User>).email;']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'class with its own JSON form',
    endpoint: USER,
    api: {
      'package.json': PKG_API,
      'src/User.ts': `export class User {
  constructor(private readonly row: { id: string; full_name: string; email: string }) {}
  toJSON() {
    return { id: this.row.id, name: this.row.full_name, email: this.row.email };
  }
}
`,
      'src/app.ts': `import express from 'express';
import { User } from './User';
declare function find(id: string): Promise<{ id: string; full_name: string; email: string }>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  res.json(new User(await find(req.params.id)));
});
`,
    },
    web: web({
      'src/user.ts': `export const name = (id: string) =>
  fetch('/api/users/' + id).then((r) => r.json()).then((u) => u.name);
`,
    }),
    reads: ['name'],
    changes: [
      {
        title: 'renames the field in toJSON',
        edits: { 'src/User.ts': [['name: this.row.full_name', 'fullName: this.row.full_name']] },
        expect: 'failed',
        fields: ['name'],
      },
      {
        title: 'reads another column for the same field',
        edits: { 'src/User.ts': [['name: this.row.full_name', 'name: this.row.email']] },
        expect: 'passed',
      },
    ],
  },
];
