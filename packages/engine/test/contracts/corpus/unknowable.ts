import type { Change, Pair } from './run';

/**
 * Code whose contract cannot be established by reading it. A person could not vouch for these
 * changes either, so the engine has to say that it does not know. `passed` would be a lie.
 */

const PKG_API = '{ "name": "api", "dependencies": { "express": "^5.0.0", "mongoose": "^9.0.0" } }';
const PKG_WEB = '{ "name": "web" }';

const READER = {
  'package.json': PKG_WEB,
  'src/user.ts': `export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  return user.name + ' ' + user.email;
}
`,
};

const TYPED_API = {
  'package.json': PKG_API,
  'src/app.ts': `import express from 'express';
interface User { id: string; name: string; email: string; settings: { theme: string; locale: string } }
declare function load(id: string): Promise<User>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  res.json(user);
});
`,
};

const renameName: Change = {
  title: 'renames a field',
  edits: { 'src/app.ts': [['id: string; name: string;', 'id: string; fullName: string;']] },
  expect: 'unknown',
};

export const unknowable: Pair[] = [
  {
    name: 'lean() documents sent as they are stored',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/models/User.ts': `import { Schema, model } from 'mongoose';
const schema = new Schema({ name: { type: String, required: true }, email: String });
export const User = model('User', schema);
`,
      'src/app.ts': `import express from 'express';
import { User } from './models/User';
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await User.findById(req.params.id).lean();
  if (!user) return res.status(404).json({ error: 'missing' });
  res.json(user);
});
`,
    },
    web: READER,
    reads: ['name', 'email'],
    changes: [
      {
        title: 'renames the field in the schema',
        edits: { 'src/models/User.ts': [['{ name: { type', '{ fullName: { type']] },
        expect: 'unknown',
      },
      {
        title: 'hides a field in the query',
        edits: { 'src/app.ts': [['.lean()', ".select('-email').lean()"]] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'zod-inferred response type from a package that is not available',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/schema.ts': `import { z } from 'zod';
export const userSchema = z.object({ id: z.string(), name: z.string(), email: z.string() });
export type User = z.infer<typeof userSchema>;
`,
      'src/app.ts': `import express from 'express';
import type { User } from './schema';
declare function load(id: string): Promise<User>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user: User = await load(req.params.id);
  res.json(user);
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'renames the field in the schema',
        edits: { 'src/schema.ts': [['name: z.string()', 'fullName: z.string()']] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'dictionary response',
    endpoint: 'GET /api/rates',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
interface Rate { value: number; updatedAt: string }
const rates: Record<string, Rate> = {};
const app = express();
app.get('/api/rates', (_req, res) => {
  res.json(rates);
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/rates.ts': `export async function euro(): Promise<number> {
  const res = await fetch('/api/rates');
  const rates = (await res.json()) as Record<string, { value: number }>;
  return rates.EUR.value;
}
`,
    },
    changes: [
      {
        title: 'renames the value of every entry',
        edits: { 'src/app.ts': [['{ value: number;', '{ rate: number;']] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'fields copied with a computed key',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
const VISIBLE = ['id', 'name', 'email'];
declare function load(id: string): Promise<Record<string, unknown>>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  const out: Record<string, unknown> = {};
  for (const key of VISIBLE) out[key] = user[key];
  res.json(out);
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'stops copying a field',
        edits: { 'src/app.ts': [["['id', 'name', 'email']", "['id', 'email']"]] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'object that is changed before it is sent',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
interface User { id: string; name?: string; email: string }
declare function load(id: string): Promise<User>;
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const user = await load(req.params.id);
  res.json(user);
});
`,
    },
    web: READER,
    reads: ['name', 'email'],
    changes: [
      {
        title: 'deletes a field from the object',
        edits: {
          'src/app.ts': [['  res.json(user);', '  delete user.name;\n  res.json(user);']],
        },
        // The type still allows the name, so the compiler does not object.
        expect: 'failed',
        fields: ['name'],
      },
    ],
  },
  {
    name: 'response passed on from another service',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/api/users/:id', async (req, res) => {
  const upstream = await fetch(process.env.DIRECTORY_URL + '/people/' + req.params.id);
  res.json(await upstream.json());
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'asks the new version of the service',
        edits: { 'src/app.ts': [["'/people/'", "'/v2/people/'"]] },
        expect: 'unknown',
      },
    ],
  },
  {
    name: 'consumer that picks fields by name at run time',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/table.ts': `const COLUMNS = ['name', 'email'];
export async function row(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  return COLUMNS.map((column) => user[column]);
}
`,
    },
    changes: [renameName],
  },
  {
    name: 'consumer that hands the response to a package',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/form.ts': `import { pick } from 'lodash';
import { openForm } from '@acme/forms';
export async function edit(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  openForm(pick(user, ['name', 'email']));
}
`,
    },
    changes: [renameName],
  },
  {
    name: 'consumer that hands one part of the response to a package',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/theme.ts': `import { applyTheme } from '@acme/themes';
export async function start(id: string) {
  const res = await fetch('/api/users/' + id);
  const { settings } = await res.json();
  applyTheme(settings);
}
`,
    },
    reads: ['settings'],
    changes: [
      {
        title: 'renames a field inside that part',
        edits: { 'src/app.ts': [['{ theme: string;', '{ colorScheme: string;']] },
        expect: 'unknown',
      },
      {
        title: 'renames that part',
        edits: { 'src/app.ts': [['; settings: {', '; preferences: {']] },
        expect: 'failed',
        fields: ['settings'],
      },
    ],
  },
  {
    name: 'response kept in a module level cache',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/cache.ts': `const cache = new Map();
export async function warm(id: string) {
  const res = await fetch('/api/users/' + id);
  cache.set(id, await res.json());
}
export const nameOf = (id: string) => cache.get(id).name;
`,
    },
    changes: [renameName],
  },
  {
    name: 'response stored on a class instance without types',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/session.js': `export class Session {
  async start(id) {
    const res = await fetch('/api/users/' + id);
    this.user = await res.json();
  }
  title() {
    return this.user.name;
  }
}
`,
    },
    changes: [renameName],
  },
  {
    name: 'response dispatched to a reducer without types',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/store.js': `import { createStore } from 'redux';
const store = createStore((state = {}, action) =>
  action.type === 'user/loaded' ? { ...state, user: action.payload } : state,
);
export async function load(id) {
  const res = await fetch('/api/users/' + id);
  store.dispatch({ type: 'user/loaded', payload: await res.json() });
}
export const title = () => store.getState().user.name;
`,
    },
    changes: [renameName],
  },
  {
    name: 'response shared through a context that a package creates',
    endpoint: 'GET /api/users/:param',
    api: TYPED_API,
    web: {
      'package.json': PKG_WEB,
      'src/context.jsx': `import { useEffect, useState } from 'react';
import { createStrictContext } from '@acme/strict-context';
const [UserContextProvider, useUserContext] = createStrictContext('User');
export function UserProvider({ id, children }) {
  const [user, setUser] = useState(null);
  useEffect(() => {
    fetch('/api/users/' + id).then((r) => r.json()).then(setUser);
  }, [id]);
  return <UserContextProvider value={user}>{children}</UserContextProvider>;
}
export const useCurrentUser = () => useUserContext('useCurrentUser');
`,
      'src/Hello.jsx': `import { useCurrentUser } from './context';
export function Hello() {
  const user = useCurrentUser();
  return user ? <p>Hello {user.name}</p> : null;
}
`,
    },
    changes: [renameName],
  },
  {
    name: 'two registrations of one route, one of them unreadable',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
import { legacyUser } from '@acme/legacy';
const app = express();
app.get('/api/users/:id', (req, res, next) => {
  if (req.query.legacy) return res.json(legacyUser(req.params.id));
  next();
});
app.get('/api/users/:id', (req, res) => {
  res.json({ name: 'Ada', email: 'ada@example.com' });
});
`,
    },
    web: READER,
    changes: [
      {
        title: 'removes a field from the readable one',
        edits: { 'src/app.ts': [["{ name: 'Ada', email:", '{ email:']] },
        expect: 'unknown',
      },
    ],
  },
];
