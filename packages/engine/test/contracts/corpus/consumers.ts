import type { Change, Pair } from './run';

/** Different ways to write a client, all against the same small API. */

const PKG_WEB = '{ "name": "web", "dependencies": { "react": "19.0.0" } }';

const USERS_API = {
  'package.json': '{ "name": "api", "dependencies": { "express": "^5.0.0" } }',
  'src/app.ts': `import express from 'express';
import { getUser, listUsers } from './users';
const app = express();
app.get('/api/users/:id', async (req, res) => {
  res.json(await getUser(req.params.id));
});
app.get('/api/users', async (_req, res) => {
  res.json(await listUsers());
});
app.post('/api/users', async (req, res) => {
  res.status(201).json(await getUser('new'));
});
`,
  'src/users.ts': `export interface Address { street: string; city: string; country: string }
export interface UserDetail {
  id: string;
  name: string;
  email: string;
  nickname?: string;
  status: 'active' | 'invited';
  address: Address;
  tags: string[];
  createdAt: Date;
}
export interface UserSummary { id: string; name: string; status: 'active' | 'invited' }
export async function getUser(id: string): Promise<UserDetail> {
  throw new Error('not stored ' + id);
}
export async function listUsers(): Promise<{ items: UserSummary[]; total: number }> {
  return { items: [], total: 0 };
}
`,
};

const detail = (from: string, to: string): Change['edits'] => ({ 'src/users.ts': [[from, to]] });

const DETAIL = 'GET /api/users/:param';
const LIST = 'GET /api/users';

const renameName: Change = {
  title: 'renames the name of one user',
  edits: detail('  name: string;\n', '  fullName: string;\n'),
  expect: 'failed',
  fields: ['name'],
};
const renameCity: Change = {
  title: 'renames the city',
  edits: detail('city: string', 'town: string'),
  expect: 'failed',
  fields: ['address.city'],
};
const dropTags: Change = {
  title: 'drops the tags, which nobody uses',
  edits: detail('  tags: string[];\n', ''),
  expect: 'passed',
};
const addPhone: Change = {
  title: 'adds a phone number',
  edits: detail('  email: string;\n', '  email: string;\n  phone: string | null;\n'),
  expect: 'passed',
};

export const consumers: Pair[] = [
  {
    name: 'destructuring with new names, defaults and nesting',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/card.ts': `export async function card(id: string) {
  const res = await fetch(\`/api/users/\${id}\`);
  if (!res.ok) return null;
  const {
    name: displayName,
    nickname = 'none',
    address: { city: town },
  } = await res.json();
  return [displayName, nickname, town].join(' ');
}
`,
    },
    reads: ['name', 'nickname', 'address', 'address.city'],
    changes: [
      renameName,
      renameCity,
      dropTags,
      addPhone,
      {
        title: 'stops sending a field that was optional and has a default here',
        edits: detail('  nickname?: string;\n', ''),
        expect: 'warning',
      },
      {
        title: 'sends the address as one line of text',
        edits: detail('  address: Address;', '  address: string;'),
        expect: 'failed',
      },
    ],
  },
  {
    name: 'axios instance with a base URL and unwrapped data',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/http.ts': `import axios from 'axios';
export const http = axios.create({ baseURL: '/api', timeout: 5000 });
`,
      'src/userApi.ts': `import { http } from './http';
export interface User { id: string; name: string; email: string; address: { city: string } }
export const userApi = {
  async one(id: string): Promise<User> {
    const { data } = await http.get<User>(\`/users/\${id}\`);
    return data;
  },
};
`,
      'src/mail.ts': `import { userApi } from './userApi';
export async function mailTo(id: string) {
  const user = await userApi.one(id);
  return \`"\${user.name}" <\${user.email}>\`;
}
`,
    },
    reads: ['name', 'email'],
    changes: [
      { ...renameName, cites: ['src/mail.ts'] },
      dropTags,
      {
        title: 'renames the city, which the declared type requires',
        edits: detail('city: string', 'town: string'),
        expect: 'failed',
        fields: ['address.city'],
        cites: ['src/userApi.ts'],
      },
      {
        title: 'makes the email optional',
        edits: detail('  email: string;', '  email?: string;'),
        expect: 'warning',
      },
      {
        title: 'can send null as the email',
        edits: detail('  email: string;', '  email: string | null;'),
        expect: 'warning',
      },
    ],
  },
  {
    name: 'React Query with a select function and a child component',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/api.ts': `import axios from 'axios';
const client = axios.create({ baseURL: import.meta.env.VITE_API_URL });
export const fetchUser = (id: string) => client.get(\`/api/users/\${id}\`).then((r) => r.data);
`,
      'src/useUser.ts': `import { useQuery } from '@tanstack/react-query';
import { fetchUser } from './api';
export function useUser(id: string) {
  return useQuery({
    queryKey: ['user', id],
    queryFn: () => fetchUser(id),
    select: (user) => ({ label: user.name, city: user.address.city, isActive: user.status === 'active' }),
  });
}
`,
      'src/UserPage.tsx': `import { useUser } from './useUser';
import { Badge } from './Badge';
export function UserPage({ id }: { id: string }) {
  const { data, isLoading } = useUser(id);
  if (isLoading || !data) return <p>Loading</p>;
  return (
    <main>
      <h1>{data.label}</h1>
      <Badge active={data.isActive} text={data.city} />
    </main>
  );
}
`,
      'src/Badge.tsx': `export const Badge = ({ active, text }: { active: boolean; text: string }) => (
  <span data-active={active}>{text}</span>
);
`,
    },
    reads: ['name', 'address', 'address.city', 'status'],
    changes: [
      { ...renameName, cites: ['src/useUser.ts'] },
      renameCity,
      dropTags,
      {
        title: 'adds a status that the comparison does not know',
        edits: detail(
          "  status: 'active' | 'invited';\n  address",
          "  status: 'active' | 'invited' | 'locked';\n  address",
        ),
        expect: 'warning',
      },
    ],
  },
  {
    name: 'SWR with a shared fetcher and props through two components',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/fetcher.ts': `export const fetcher = (url: string) => fetch(url).then((r) => r.json());
`,
      'src/Profile.tsx': `import useSWR from 'swr';
import { fetcher } from './fetcher';
import { ProfileHeader } from './ProfileHeader';
export default function Profile({ id }: { id: string }) {
  const { data: user, error } = useSWR(id ? \`/api/users/\${id}\` : null, fetcher);
  if (error) return <p>{error.message}</p>;
  if (!user) return null;
  return <ProfileHeader person={user} />;
}
`,
      'src/ProfileHeader.tsx': `import { Location } from './Location';
export function ProfileHeader({ person }) {
  return (
    <header>
      <h1>{person.name}</h1>
      <Location {...person.address} />
    </header>
  );
}
`,
      'src/Location.tsx': `export const Location = ({ city, country }) => <p>{city}, {country}</p>;
`,
    },
    reads: ['name', 'address', 'address.city', 'address.country'],
    changes: [
      { ...renameName, cites: ['src/ProfileHeader.tsx'] },
      { ...renameCity, cites: ['src/Location.tsx'] },
      {
        title: 'drops the street, which nobody uses',
        edits: detail('street: string; ', ''),
        expect: 'passed',
      },
      dropTags,
    ],
  },
  {
    name: 'list in React state rendered with map and key',
    endpoint: LIST,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/UserList.tsx': `import { useEffect, useState } from 'react';
type Row = { id: string; name: string };
export function UserList() {
  const [users, setUsers] = useState<Row[]>([]);
  const [total, setTotal] = useState(0);
  useEffect(() => {
    let active = true;
    (async () => {
      const res = await fetch('/api/users');
      const body = await res.json();
      if (!active) return;
      setUsers(body.items);
      setTotal(body.total);
    })();
    return () => {
      active = false;
    };
  }, []);
  return (
    <section>
      <h2>{total} users</h2>
      <ul>
        {users.map((user) => (
          <li key={user.id}>{user.name}</li>
        ))}
      </ul>
    </section>
  );
}
`,
    },
    reads: ['items', 'items.id', 'items.name', 'total'],
    changes: [
      {
        title: 'renames the list',
        edits: {
          'src/users.ts': [
            ['{ items: UserSummary[]; total', '{ users: UserSummary[]; total'],
            ['{ items: [], total', '{ users: [], total'],
          ],
        },
        expect: 'failed',
        fields: ['items'],
      },
      {
        title: 'renames a field of the list entries',
        edits: detail('UserSummary { id: string; name:', 'UserSummary { id: string; title:'),
        expect: 'failed',
        fields: ['items.name'],
      },
      {
        title: 'renames the same field, but only for the single user',
        edits: detail('  name: string;\n', '  fullName: string;\n'),
        expect: 'passed',
      },
      {
        title: 'renames a field of an endpoint that nobody is known to call',
        endpoint: DETAIL,
        edits: detail('  name: string;\n', '  fullName: string;\n'),
        expect: 'warning',
      },
      {
        title: 'uses numeric ids',
        edits: detail('UserSummary { id: string', 'UserSummary { id: number'),
        expect: 'failed',
        fields: ['items.id'],
      },
    ],
  },
  {
    name: 'class based API client with a generic request method',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/ApiClient.ts': `export class ApiError extends Error {}
export class ApiClient {
  constructor(private readonly baseUrl: string) {}
  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await fetch(\`\${this.baseUrl}\${path}\`, {
      method,
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!response.ok) {
      const problem = await response.json().catch(() => ({}));
      throw new ApiError(problem.title ?? response.statusText);
    }
    return response.json() as Promise<T>;
  }
  get<T>(path: string) {
    return this.request<T>('GET', path);
  }
  post<T>(path: string, body: unknown) {
    return this.request<T>('POST', path, body);
  }
}
`,
      'src/users.ts': `import { ApiClient } from './ApiClient';
export type User = { id: string; name: string; email: string };
const client = new ApiClient(import.meta.env.VITE_API_URL);
export const getUser = (id: string) => client.get<User>(\`/api/users/\${id}\`);
export const createUser = (email: string) => client.post<User>('/api/users', { email });
`,
      'src/greet.ts': `import { getUser } from './users';
export const greet = async (id: string) => 'Hello ' + (await getUser(id)).name;
`,
    },
    reads: ['name'],
    changes: [
      { ...renameName, cites: ['src/greet.ts'] },
      dropTags,
      {
        title: 'removes the route for creating users',
        endpoint: 'POST /api/users',
        edits: {
          'src/app.ts': [
            [
              "app.post('/api/users', async (req, res) => {\n  res.status(201).json(await getUser('new'));\n});\n",
              '',
            ],
          ],
        },
        expect: 'failed',
      },
      {
        title: 'updates users with PATCH, in the same file, which nobody calls yet',
        edits: {
          'src/app.ts': [
            [
              "app.post('/api/users'",
              "app.patch('/api/users/:id', (_req, res) => res.sendStatus(204));\napp.post('/api/users'",
            ],
          ],
        },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'store that keeps the typed response and components that read it',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/types.ts': `export interface User { id: string; name: string; email: string; status: 'active' | 'invited' }
`,
      'src/store.ts': `import { create } from 'zustand';
import type { User } from './types';
interface UserState { current: User | null; load: (id: string) => Promise<void> }
export const useUserStore = create<UserState>((set) => ({
  current: null,
  load: async (id) => {
    const res = await fetch(\`/api/users/\${id}\`);
    const user: User = await res.json();
    set({ current: user });
  },
}));
`,
      'src/Avatar.tsx': `import { useUserStore } from './store';
export function Avatar() {
  const user = useUserStore((s) => s.current);
  if (user?.status !== 'active') return null;
  return <img alt={user.name} src={'/avatars/' + user.id} />;
}
`,
    },
    changes: [
      { ...renameName },
      {
        title: 'renames the email, which the declared type requires',
        edits: detail('  email: string;', '  mail: string;'),
        expect: 'failed',
        fields: ['email'],
      },
      dropTags,
    ],
  },
  {
    name: 'zod schema that validates the response',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/user.ts': `import { z } from 'zod';
const UserSchema = z.object({ id: z.string(), name: z.string(), address: z.object({ city: z.string() }) });
export type User = z.infer<typeof UserSchema>;
export async function loadUser(id: string): Promise<User> {
  const response = await fetch('/api/users/' + id);
  return UserSchema.parse(await response.json());
}
`,
      'src/label.ts': `import { loadUser } from './user';
export async function label(id: string) {
  const user = await loadUser(id);
  return user.name.toUpperCase() + ', ' + user.address.city;
}
`,
    },
    // Nobody uses the id, but the schema rejects a response without it.
    reads: ['id', 'name', 'address', 'address.city'],
    changes: [{ ...renameName, cites: ['src/label.ts', 'src/user.ts'] }, renameCity, dropTags],
  },
  {
    name: 'tolerant reader that accepts the old and the new field',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/user.ts': `interface User { id: string; name?: string; fullName?: string; email: string }
export async function title(id: string) {
  const res = await fetch('/api/users/' + id);
  const user: User = await res.json();
  return user.fullName ?? user.name ?? user.email;
}
`,
    },
    reads: ['email', 'fullName', 'name'],
    changes: [
      {
        title: 'renames the name after the consumer was prepared for it',
        edits: detail('  name: string;\n', '  fullName: string;\n'),
        expect: 'passed',
      },
      {
        title: 'renames the name to something the consumer does not know',
        edits: detail('  name: string;\n', '  displayName: string;\n'),
        expect: 'warning',
      },
      {
        title: 'removes the last fallback, which is not needed while there is a name',
        edits: detail('  email: string;\n', ''),
        expect: 'warning',
      },
    ],
  },
  {
    name: 'fixed text as a fallback hides nothing',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/user.ts': `export async function title(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  return user.name ?? 'Unknown user';
}
`,
    },
    reads: ['name'],
    changes: [renameName, dropTags],
  },
  {
    name: 'enum narrowing with a constant map',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/status.ts': `enum Status { Active = 'active', Invited = 'invited' }
interface User { status: Status }
const LABELS: Record<Status, string> = { [Status.Active]: 'Active', [Status.Invited]: 'Pending' };
export async function statusLabel(id: string) {
  const user = (await (await fetch('/api/users/' + id)).json()) as User;
  return LABELS[user.status];
}
`,
    },
    reads: ['status'],
    changes: [
      {
        title: 'adds a status that has no label',
        edits: detail(
          "  status: 'active' | 'invited';\n  address",
          "  status: 'active' | 'invited' | 'locked';\n  address",
        ),
        expect: 'warning',
      },
      {
        title: 'renames one status',
        edits: detail(
          "  status: 'active' | 'invited';\n  address",
          "  status: 'active' | 'pending';\n  address",
        ),
        expect: 'warning',
      },
      {
        title: 'sends the status as a number',
        edits: detail("  status: 'active' | 'invited';\n  address", '  status: 0 | 1;\n  address'),
        expect: 'failed',
        fields: ['status'],
      },
      dropTags,
    ],
  },
  {
    name: 'error handling that looks at optional error fields',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/user.ts': `interface UserResponse { name: string; message?: string; code?: string }
export async function userName(id: string) {
  const res = await fetch('/api/users/' + id);
  const body: UserResponse = await res.json();
  if (!res.ok) {
    console.warn(body.code);
    throw new Error(body.message);
  }
  return body.name;
}
`,
    },
    reads: ['name'],
    changes: [
      renameName,
      addPhone,
      {
        title: 'sends a message with every user and then removes nothing',
        edits: detail('  email: string;\n', '  email: string;\n  message?: string;\n'),
        expect: 'passed',
      },
    ],
  },
  {
    name: 'a pull request in the web repository',
    endpoint: DETAIL,
    api: USERS_API,
    web: {
      'package.json': PKG_WEB,
      'src/user.ts': `export async function title(id: string) {
  const res = await fetch('/api/users/' + id);
  const user = await res.json();
  return user.name;
}
`,
    },
    reads: ['name'],
    changes: [
      {
        title: 'starts to read a field that exists',
        side: 'web',
        edits: { 'src/user.ts': [['return user.name;', "return user.name + ' ' + user.email;"]] },
        expect: 'passed',
      },
      {
        title: 'starts to read a field that does not exist',
        side: 'web',
        edits: { 'src/user.ts': [['return user.name;', "return user.name + ' ' + user.phone;"]] },
        expect: 'failed',
        fields: ['phone'],
      },
      {
        title: 'asks for a field that may exist one day, with a fallback',
        side: 'web',
        edits: { 'src/user.ts': [['return user.name;', 'return user.fullName ?? user.name;']] },
        expect: 'passed',
      },
      {
        title: 'calls a path that nobody serves',
        side: 'web',
        endpoint: 'GET /api/people/:param',
        edits: { 'src/user.ts': [["'/api/users/' + id", "'/api/people/' + id"]] },
        expect: 'warning',
      },
      {
        title: 'reads a nested field with the wrong name',
        side: 'web',
        edits: { 'src/user.ts': [['return user.name;', 'return user.address.zip;']] },
        expect: 'failed',
        fields: ['address.zip'],
      },
    ],
  },
];
