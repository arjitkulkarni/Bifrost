import type { Change, Pair } from './run';

/** User interfaces as they are usually written: tables, forms, rest props, stores, models. */

const PKG_WEB = '{ "name": "web", "dependencies": { "react": "^19" } }';
const USER = 'GET /api/users/:param';
const USERS = 'GET /api/users';

const FIELDS = `  id: string;
  name: string;
  email: string;
  role: 'admin' | 'member';
  address: { city: string; zip: string };
`;

const API = {
  'package.json': '{ "name": "api", "dependencies": { "express": "^5.0.0" } }',
  'src/user.ts': `export interface User {
${FIELDS}}
export declare const store: { one(id: string): Promise<User>; all(): Promise<User[]> };
`,
  'src/app.ts': `import express from 'express';
import { store } from './user';
const app = express();
app.get('/api/users', async (_req, res) => { res.json(await store.all()); });
app.get('/api/users/:id', async (req, res) => { res.json(await store.one(req.params.id)); });
`,
};

const change = (
  title: string,
  from: string,
  to: string,
  expect: Change['expect'],
  fields?: string[],
): Change => ({
  title,
  edits: { 'src/user.ts': [[from, to]] },
  expect,
  ...(fields ? { fields } : {}),
});
const renameName = (expect: Change['expect'], field = 'name') =>
  change(
    'renames the name',
    '  name: string',
    '  fullName: string',
    expect,
    expect === 'failed' ? [field] : undefined,
  );
const dropEmail = (expect: Change['expect']) =>
  change(
    'drops the address',
    '  email: string;\n',
    '',
    expect,
    expect === 'failed' ? ['email'] : undefined,
  );
const addPhone = change(
  'adds a field',
  '  id: string;',
  '  id: string;\n  phone: string;',
  'passed',
);

const app = (files: Record<string, string>) => ({ 'package.json': PKG_WEB, ...files });
const LOAD = `export const loadUser = async (id: string) => (await fetch('/api/users/' + id)).json();
export const loadUsers = async () => (await fetch('/api/users')).json();
`;

export const screens: Pair[] = [
  {
    name: 'columns described by field names in a table package',
    endpoint: USERS,
    api: API,
    web: app({
      'src/api.ts': LOAD,
      'src/Users.tsx': `import { DataGrid } from '@mui/x-data-grid';
import { useEffect, useState } from 'react';
import { loadUsers } from './api';
const columns = [{ field: 'name', headerName: 'Name' }, { field: 'email', headerName: 'Mail' }];
export function Users() {
  const [rows, setRows] = useState([]);
  useEffect(() => { loadUsers().then(setRows); }, []);
  return <DataGrid rows={rows} columns={columns} />;
}
`,
    }),
    changes: [renameName('unknown'), addPhone],
  },
  {
    name: 'typed rows given to a table package',
    endpoint: USERS,
    api: API,
    web: app({
      'src/Users.tsx': `import { createColumnHelper, useReactTable } from '@tanstack/react-table';
import useSWR from 'swr';
interface Row { id: string; name: string }
const column = createColumnHelper<Row>();
const columns = [column.accessor('name', { header: 'Name' })];
const fetcher = (url: string) => fetch(url).then((r) => r.json());
export function Users() {
  const { data } = useSWR<Row[]>('/api/users', fetcher);
  const table = useReactTable({ data: data ?? [], columns });
  return <p>{table.getRowCount()}</p>;
}
`,
    }),
    changes: [renameName('failed'), dropEmail('passed'), addPhone],
  },
  {
    name: 'field picked by a path in a text',
    endpoint: USER,
    api: API,
    web: app({
      'src/api.ts': LOAD,
      'src/city.ts': `import get from 'lodash/get';
import { loadUser } from './api';
export const city = async (id: string) => get(await loadUser(id), 'address.city', '-');
`,
    }),
    changes: [change('renames the city', '{ city: string', '{ town: string', 'unknown'), addPhone],
  },
  {
    name: 'rest props handed through two components',
    endpoint: USER,
    api: API,
    web: app({
      'src/api.ts': LOAD,
      'src/Card.tsx': `import { useEffect, useState } from 'react';
import { loadUser } from './api';
import { Details } from './Details';
export function Card({ id }: { id: string }) {
  const [user, setUser] = useState<any>(null);
  useEffect(() => { loadUser(id).then((loaded) => setUser(loaded)); }, [id]);
  if (!user) return null;
  const { role, ...rest } = user;
  return <section className={role}><Details {...rest} /></section>;
}
`,
      'src/Details.tsx': `import { Address } from './Address';
export function Details({ name, ...others }: any) {
  return <div><h2>{name}</h2><Address {...others} /></div>;
}
`,
      'src/Address.tsx': `export const Address = ({ address }: any) => <span>{address.city}</span>;
`,
    }),
    reads: ['address', 'address.city', 'name', 'role'],
    changes: [
      renameName('failed'),
      dropEmail('passed'),
      {
        ...change('renames the city', '{ city: string', '{ town: string', 'failed', [
          'address.city',
        ]),
        cites: ['src/Address.tsx'],
      },
      change('drops the zip code', '; zip: string', '', 'passed'),
    ],
  },
  {
    name: 'form filled with the loaded values',
    endpoint: USER,
    api: API,
    web: app({
      'src/Form.tsx': `import { useEffect } from 'react';
import { useForm } from 'react-hook-form';
interface Values { name: string; email: string }
export function Form({ id }: { id: string }) {
  const { register, reset } = useForm<Values>();
  useEffect(() => {
    fetch('/api/users/' + id).then((r) => r.json() as Promise<Values>).then((values) => reset(values));
  }, [id, reset]);
  return <form><input {...register('name')} /><input {...register('email')} /></form>;
}
`,
    }),
    changes: [
      renameName('failed'),
      dropEmail('failed'),
      change('drops the role', "  role: 'admin' | 'member';\n", '', 'passed'),
    ],
  },
  {
    name: 'model class made from the plain response',
    endpoint: USER,
    api: API,
    web: app({
      'src/api.ts': LOAD,
      'src/Person.ts': `export class Person {
  readonly label: string;
  readonly mail: string;
  private constructor(data: any) {
    this.label = data.name;
    this.mail = data.email.toLowerCase();
  }
  static from(data: any) { return new Person(data); }
}
`,
      'src/page.ts': `import { loadUser } from './api';
import { Person } from './Person';
export const page = async (id: string) => Person.from(await loadUser(id)).label;
`,
    }),
    reads: ['email', 'name'],
    changes: [renameName('failed'), dropEmail('failed'), addPhone],
  },
  {
    name: 'status code compared before the body is used',
    endpoint: USER,
    api: {
      ...API,
      'src/app.ts': API['src/app.ts'].replace(
        '(req, res) => { res.json(await store.one(req.params.id)); }',
        "(req, res) => { if (req.params.id === '0') return res.status(404).json({ message: 'nobody', code: 4 }); return res.json(await store.one(req.params.id)); }",
      ),
    },
    web: app({
      'src/label.ts': `export async function label(id: string) {
  const res = await fetch('/api/users/' + id);
  const body = await res.json();
  return res.status === 200 ? body.name : body.message;
}
`,
    }),
    reads: ['name'],
    changes: [
      renameName('failed'),
      {
        title: 'renames the text for unknown users',
        edits: { 'src/app.ts': [["message: 'nobody'", "error: 'nobody'"]] },
        expect: 'failed',
        fields: ['message'],
      },
      {
        title: 'drops the code for unknown users',
        edits: { 'src/app.ts': [[', code: 4', '']] },
        expect: 'passed',
      },
      dropEmail('passed'),
    ],
  },
  {
    name: 'service class with an observable client',
    endpoint: USER,
    api: API,
    web: app({
      'src/user.service.ts': `import { HttpClient } from '@angular/common/http';
import { Injectable } from '@angular/core';
import { map, type Observable } from 'rxjs';
export interface UserDto { id: string; name: string; email: string }
@Injectable({ providedIn: 'root' })
export class UserService {
  constructor(private readonly http: HttpClient) {}
  label(id: string): Observable<string> {
    return this.http.get<UserDto>(\`/api/users/\${id}\`).pipe(map((user) => user.name));
  }
}
`,
    }),
    changes: [renameName('failed'), dropEmail('failed'), addPhone],
  },
  {
    name: 'sorting, grouping and totals over a list',
    endpoint: USERS,
    api: API,
    web: app({
      'src/api.ts': LOAD,
      'src/report.ts': `import { loadUsers } from './api';
export async function report() {
  const users = await loadUsers();
  const sorted = [...users].sort((a, b) => a.name.localeCompare(b.name));
  const byCity = sorted.reduce((groups, user) => {
    (groups[user.address.city] ??= []).push(user.email);
    return groups;
  }, {});
  const admins = sorted.filter(({ role }) => role === 'admin').length;
  return { byCity, admins };
}
`,
    }),
    reads: ['address', 'address.city', 'email', 'name', 'role'],
    changes: [
      renameName('failed'),
      dropEmail('failed'),
      change('drops the zip code', '; zip: string', '', 'passed'),
      change('renames a role', "'admin' | 'member'", "'owner' | 'member'", 'warning'),
      change('adds a role', "'admin' | 'member'", "'admin' | 'member' | 'guest'", 'warning'),
    ],
  },
  {
    name: 'response merged into defaults',
    endpoint: USER,
    api: API,
    web: app({
      'src/api.ts': LOAD,
      'src/label.ts': `import { loadUser } from './api';
const DEFAULTS = { name: 'Nobody', email: '' };
export async function label(id: string) {
  const user = { ...DEFAULTS, ...(await loadUser(id)) };
  return user.name + user.address.city;
}
`,
    }),
    // The name may come from the defaults, so that only the rest is certain.
    changes: [
      change('renames the city', '{ city: string', '{ town: string', 'unknown'),
      renameName('unknown'),
      addPhone,
    ],
  },
];
