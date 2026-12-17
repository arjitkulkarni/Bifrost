import type { Pair } from './run';

/** Different ways to write a server. The consumer stays simple, so the producer is what is tested. */

const PKG_API = '{ "name": "api", "dependencies": { "express": "^5.0.0" } }';
const PKG_WEB = '{ "name": "web" }';

export const producers: Pair[] = [
  {
    name: 'envelope { data } built by the handler',
    endpoint: 'GET /api/users/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express from 'express';
import { findUser } from './users';

const app = express();

app.get('/api/users/:id', async (req, res) => {
  const user = await findUser(req.params.id);
  if (!user) {
    return res.status(404).json({ error: 'User not found' });
  }
  return res.json({ data: user });
});

app.listen(3000);
`,
      'src/users.ts': `export interface User {
  id: string;
  email: string;
  name: string;
}
const users = new Map<string, User>();
export async function findUser(id: string): Promise<User | undefined> {
  return users.get(id);
}
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/profile.ts': `export async function loadProfile(id: string) {
  const response = await fetch(\`/api/users/\${id}\`);
  if (!response.ok) {
    const { error } = await response.json();
    throw new Error(error);
  }
  const { data } = await response.json();
  return { title: data.name, mail: data.email };
}
`,
    },
    reads: ['data', 'data.name', 'data.email'],
    changes: [
      {
        title: 'renames a field inside the envelope',
        edits: { 'src/users.ts': [['  name: string;', '  fullName: string;']] },
        expect: 'failed',
        fields: ['data.name'],
        cites: ['src/profile.ts'],
      },
      {
        title: 'adds metadata next to the data',
        edits: {
          'src/app.ts': [['res.json({ data: user })', 'res.json({ data: user, meta: { v: 2 } })']],
        },
        expect: 'passed',
      },
      {
        title: 'removes the envelope',
        edits: { 'src/app.ts': [['res.json({ data: user })', 'res.json(user)']] },
        expect: 'failed',
        fields: ['data'],
      },
      {
        title: 'renames the text of the error body, which the consumer shows',
        edits: {
          'src/app.ts': [["{ error: 'User not found' }", "{ message: 'User not found' }"]],
        },
        expect: 'failed',
        fields: ['error'],
      },
      {
        title: 'adds a code to the error body',
        edits: {
          'src/app.ts': [
            ["{ error: 'User not found' }", "{ error: 'User not found', code: 'E404' }"],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'adds an unrelated field',
        edits: { 'src/users.ts': [['  name: string;', '  name: string;\n  phone?: string;']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'paginated list with a typed page',
    endpoint: 'GET /orders',
    api: {
      'package.json': PKG_API,
      'src/server.ts': `import express from 'express';
import ordersRouter from './orders/router';
const app = express();
app.use('/orders', ordersRouter);
export default app;
`,
      'src/pagination.ts': `export interface Page<T> {
  items: T[];
  page: number;
  pageSize: number;
  total: number;
}
export function paginate<T>(all: T[], page: number, pageSize: number): Page<T> {
  const start = (page - 1) * pageSize;
  return { items: all.slice(start, start + pageSize), page, pageSize, total: all.length };
}
`,
      'src/orders/router.ts': `import { Router } from 'express';
import { paginate } from '../pagination';
import { orders } from './store';

const router = Router();
router.get('/', (req, res) => {
  const page = Number(req.query.page ?? 1);
  res.json(paginate(orders, page, 20));
});
export default router;
`,
      'src/orders/store.ts': `export type OrderStatus = 'open' | 'paid' | 'shipped';
export interface Order {
  id: number;
  status: OrderStatus;
  lines: { sku: string; quantity: number }[];
  createdAt: Date;
}
export const orders: Order[] = [];
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/orders.ts': `type Order = { id: number; status: string; lines: { sku: string; quantity: number }[]; createdAt: string };

export async function listOrders(page: number) {
  const res = await fetch('/orders?page=' + page);
  const body: { items: Order[]; total: number } = await res.json();
  const rows = body.items.map((order) => ({
    id: order.id,
    units: order.lines.reduce((sum, line) => sum + line.quantity, 0),
  }));
  return { rows, pages: Math.ceil(body.total / 20) };
}
`,
    },
    reads: ['items', 'items.id', 'items.lines', 'items.lines.quantity', 'total'],
    changes: [
      {
        title: 'renames total',
        edits: {
          'src/pagination.ts': [
            ['  total: number;', '  totalCount: number;'],
            ['total: all.length', 'totalCount: all.length'],
          ],
        },
        expect: 'failed',
        fields: ['total'],
      },
      {
        title: 'turns the quantity into text',
        edits: { 'src/orders/store.ts': [['quantity: number', 'quantity: string']] },
        expect: 'failed',
        fields: ['items.lines.quantity'],
      },
      {
        title: 'adds a cursor',
        edits: {
          'src/pagination.ts': [
            ['  total: number;', '  total: number;\n  nextPage: number | null;'],
            ['total: all.length', 'total: all.length, nextPage: null'],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'stores the date as text, which is the same JSON',
        edits: { 'src/orders/store.ts': [['createdAt: Date', 'createdAt: string']] },
        expect: 'passed',
      },
      {
        title: 'sends only the list',
        edits: {
          'src/orders/router.ts': [
            ['paginate(orders, page, 20)', 'paginate(orders, page, 20).items'],
          ],
        },
        expect: 'failed',
      },
      {
        title: 'adds an order status that the consumer types as any text',
        edits: { 'src/orders/store.ts': [["| 'shipped'", "| 'shipped' | 'returned'"]] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'class controller with an injected service and an async wrapper',
    endpoint: 'GET /v1/invoices/:param',
    api: {
      'package.json': PKG_API,
      'src/lib/asyncHandler.ts': `import type { NextFunction, Request, RequestHandler, Response } from 'express';
export const asyncHandler =
  (fn: (req: Request, res: Response, next: NextFunction) => Promise<unknown>): RequestHandler =>
  (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
`,
      'src/invoices/invoice.service.ts': `import type { InvoiceDto } from './invoice.dto';
export class InvoiceService {
  async get(id: string): Promise<InvoiceDto> {
    return { id, number: 'R-1', amountCents: 1200, customer: { id: 'c1', displayName: 'Ada' } };
  }
}
`,
      'src/invoices/invoice.dto.ts': `export class InvoiceDto {
  id!: string;
  number!: string;
  amountCents!: number;
  customer!: { id: string; displayName: string };
}
`,
      'src/invoices/invoice.controller.ts': `import type { Request, Response } from 'express';
import { InvoiceService } from './invoice.service';
export class InvoiceController {
  constructor(private readonly service: InvoiceService) {}

  public getOne = async (req: Request, res: Response) => {
    const invoice = await this.service.get(req.params.id);
    res.status(200).json(invoice);
  };
}
`,
      'src/routes.ts': `import { Router } from 'express';
import { asyncHandler } from './lib/asyncHandler';
import { InvoiceController } from './invoices/invoice.controller';
import { InvoiceService } from './invoices/invoice.service';

export function buildRoutes() {
  const router = Router();
  const controller = new InvoiceController(new InvoiceService());
  router.get('/invoices/:id', asyncHandler(controller.getOne));
  return router;
}
`,
      'src/index.ts': `import express from 'express';
import { buildRoutes } from './routes';
const app = express();
app.use('/v1', buildRoutes());
app.listen(8080);
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/invoice.ts': `interface Invoice { id: string; number: string; amountCents: number; customer: { displayName: string } }
export async function printInvoice(id: string) {
  const invoice: Invoice = await fetch('/v1/invoices/' + id).then((r) => r.json());
  return \`\${invoice.number}: \${invoice.amountCents / 100} (\${invoice.customer.displayName})\`;
}
`,
    },
    reads: ['number', 'amountCents', 'customer', 'customer.displayName'],
    changes: [
      {
        title: 'renames a nested field in the DTO',
        edits: {
          'src/invoices/invoice.dto.ts': [['displayName', 'name']],
          'src/invoices/invoice.service.ts': [['displayName', 'name']],
        },
        expect: 'failed',
        fields: ['customer.displayName'],
      },
      {
        title: 'removes a field that is declared but never read',
        edits: {
          'src/invoices/invoice.dto.ts': [['  id!: string;\n', '']],
          'src/invoices/invoice.service.ts': [['return { id, number', 'return { number']],
        },
        expect: 'failed',
        fields: ['id'],
      },
      {
        title: 'only refactors the service',
        edits: {
          'src/invoices/invoice.service.ts': [
            ['    return { id', '    const year = 2026;\n    void year;\n    return { id'],
          ],
        },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'prototype method controller bound in the route file',
    endpoint: 'GET /teams/:param',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express, { Request, Response } from 'express';
import handler from 'express-async-handler';

interface Team { id: string; title: string; memberIds: string[] }

class TeamController {
  private readonly teams: Team[] = [];
  async show(req: Request, res: Response): Promise<void> {
    const team = this.teams.find((t) => t.id === req.params.id);
    if (!team) {
      res.sendStatus(404);
      return;
    }
    res.json({ id: team.id, title: team.title, members: team.memberIds.length });
  }
}
const controller = new TeamController();
const app = express();
app.get('/teams/:id', handler(controller.show.bind(controller)));
export { app };
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/team.js': `export function teamLabel(id) {
  return fetch(\`/teams/\${id}\`)
    .then((res) => res.json())
    .then((team) => team.title + ' (' + team.members + ')');
}
`,
    },
    reads: ['title', 'members'],
    changes: [
      {
        title: 'sends the list of members instead of their number',
        edits: { 'src/app.ts': [['members: team.memberIds.length', 'members: team.memberIds']] },
        expect: 'failed',
        fields: ['members'],
      },
      {
        title: 'renames the title',
        edits: { 'src/app.ts': [['title: team.title', 'name: team.title']] },
        expect: 'failed',
        fields: ['title'],
      },
      {
        title: 'drops an id that nobody reads',
        edits: { 'src/app.ts': [['{ id: team.id, title', '{ title']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'mapped, generic and utility types',
    endpoint: 'GET /accounts/:param',
    api: {
      'package.json': PKG_API,
      'src/types.ts': `export interface AccountRecord {
  id: string;
  email: string;
  passwordHash: string;
  plan: 'free' | 'pro' | 'enterprise';
  limits: { seats: number; projects: number };
  deletedAt: Date | null;
}
export type Serialized<T> = {
  [K in keyof T]: T[K] extends Date ? string : T[K] extends Date | null ? string | null : T[K];
};
export type PublicAccount = Serialized<Omit<AccountRecord, 'passwordHash' | 'deletedAt'>>;
export interface Envelope<T, M = undefined> {
  ok: true;
  result: T;
  meta: M;
}
`,
      'src/app.ts': `import express from 'express';
import type { AccountRecord, Envelope, PublicAccount } from './types';
declare function load(id: string): Promise<AccountRecord>;

function toPublic(record: AccountRecord): PublicAccount {
  const { passwordHash, deletedAt, ...rest } = record;
  return rest;
}
const app = express();
app.get('/accounts/:id', async (req, res) => {
  const body: Envelope<PublicAccount> = { ok: true, result: toPublic(await load(req.params.id)), meta: undefined };
  res.json(body);
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/account.ts': `export async function seatsOf(id: string): Promise<number> {
  const res = await fetch(\`/accounts/\${id}\`);
  const { result: account } = (await res.json()) as {
    result: { plan: 'free' | 'pro' | 'enterprise'; limits: { seats: number } };
  };
  return account.plan === 'enterprise' ? Infinity : account.limits.seats;
}
`,
    },
    reads: ['result', 'result.plan', 'result.limits', 'result.limits.seats'],
    changes: [
      {
        title: 'omits a field that is read',
        edits: {
          'src/types.ts': [
            ["'passwordHash' | 'deletedAt'>", "'passwordHash' | 'deletedAt' | 'limits'>"],
          ],
        },
        expect: 'failed',
        fields: ['result.limits'],
      },
      {
        title: 'adds a plan that the consumer does not know',
        edits: { 'src/types.ts': [["| 'enterprise'", "| 'enterprise' | 'trial'"]] },
        expect: 'warning',
      },
      {
        title: 'no longer offers one plan',
        edits: { 'src/types.ts': [["plan: 'free' | 'pro'", "plan: 'pro'"]] },
        expect: 'passed',
      },
      {
        title: 'makes every field optional',
        edits: {
          'src/types.ts': [
            [
              "Serialized<Omit<AccountRecord, 'passwordHash' | 'deletedAt'>>",
              "Partial<Serialized<Omit<AccountRecord, 'passwordHash' | 'deletedAt'>>>",
            ],
          ],
        },
        expect: 'warning',
      },
      {
        title: 'renames the generic result',
        edits: {
          'src/types.ts': [['  result: T;', '  payload: T;']],
          'src/app.ts': [['result: toPublic', 'payload: toPublic']],
        },
        expect: 'failed',
        fields: ['result'],
      },
      {
        title: 'changes only the hidden password field',
        edits: {
          'src/types.ts': [['  passwordHash: string;', '  passwordHash: string | null;']],
        },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'untyped JavaScript with CommonJS and spreads',
    endpoint: 'GET /products/:param',
    api: {
      'package.json': PKG_API,
      'index.js': `const express = require('express');
const products = require('./products');
const app = express();
app.use('/products', products);
module.exports = app;
`,
      'products.js': `const express = require('express');
const router = express.Router();
const { describe } = require('./describe');

router.get('/:id', (req, res) => {
  const base = { id: req.params.id, sku: 'A-1', internalCost: 12 };
  const { internalCost, ...visible } = base;
  res.json({ ...visible, ...describe(base), price: { amount: 10, currency: 'EUR' } });
});
module.exports = router;
`,
      'describe.js': `exports.describe = (product) => ({ label: 'Product ' + product.sku, inStock: true });
`,
    },
    web: {
      'package.json': PKG_WEB,
      'shop.js': `async function show(id, target) {
  const res = await fetch('/products/' + id);
  const product = await res.json();
  target.textContent = product.label + ': ' + product.price.amount + ' ' + product.price.currency;
  target.hidden = !product.inStock;
}
module.exports = { show };
`,
    },
    reads: ['label', 'price', 'price.amount', 'price.currency', 'inStock'],
    changes: [
      {
        title: 'renames a field that arrives through a spread',
        edits: { 'describe.js': [["label: 'Product '", "title: 'Product '"]] },
        expect: 'failed',
        fields: ['label'],
        cites: ['shop.js'],
      },
      {
        title: 'flattens the price',
        edits: {
          'products.js': [["price: { amount: 10, currency: 'EUR' }", "price: 10, currency: 'EUR'"]],
        },
        expect: 'failed',
      },
      {
        title: 'stops hiding the cost',
        edits: { 'products.js': [['...visible, ...describe', '...base, ...describe']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'response helper shared by all handlers',
    endpoint: 'GET /api/tags',
    api: {
      'package.json': PKG_API,
      'src/http/respond.ts': `import type { Response } from 'express';
export function ok<T>(res: Response, data: T, message = 'ok') {
  return res.status(200).json({ success: true, message, data });
}
export function fail(res: Response, status: number, message: string) {
  return res.status(status).json({ success: false, message });
}
`,
      'src/tags.ts': `import { Router } from 'express';
import { fail, ok } from './http/respond';
export const tags = Router();
tags.get('/', async (_req, res) => {
  try {
    const list = [{ id: 1, label: 'new' }];
    return ok(res, list);
  } catch (error) {
    return fail(res, 500, 'Unexpected error');
  }
});
`,
      'src/app.ts': `import express from 'express';
import { tags } from './tags';
const api = express.Router();
api.use('/tags', tags);
const app = express();
app.use(express.json());
app.use('/api', api);
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/tags.ts': `interface ApiResult<T> { success: boolean; message: string; data: T }
interface Tag { id: number; label: string }
export async function tagLabels(): Promise<string[]> {
  const res = await fetch('/api/tags');
  const json = (await res.json()) as ApiResult<Tag[]>;
  if (!json.success) throw new Error(json.message);
  return json.data.map((t) => t.label);
}
`,
    },
    reads: ['success', 'data', 'data.label'],
    changes: [
      {
        title: 'renames the payload of the shared helper',
        edits: { 'src/http/respond.ts': [['message, data });', 'message, payload: data });']] },
        expect: 'failed',
        fields: ['data'],
      },
      {
        title: 'renames a field of one list entry',
        edits: { 'src/tags.ts': [["label: 'new'", "text: 'new'"]] },
        expect: 'failed',
        fields: ['data.label'],
      },
      {
        title: 'changes the error text of the helper',
        edits: { 'src/tags.ts': [["'Unexpected error'", "'Something went wrong'"]] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'discriminated union of payment methods',
    endpoint: 'GET /payment-methods',
    api: {
      'package.json': PKG_API,
      'src/app.ts': `import express, { type Response } from 'express';
type Card = { type: 'card'; id: string; last4: string; brand: string };
type Bank = { type: 'bank'; id: string; iban: string };
type PaymentMethod = Card | Bank;
const app = express();
app.get('/payment-methods', (_req, res: Response<PaymentMethod[]>) => {
  const methods: PaymentMethod[] = [];
  res.json(methods);
});
`,
    },
    web: {
      'package.json': PKG_WEB,
      'src/methods.ts': `type Method =
  | { type: 'card'; id: string; last4: string }
  | { type: 'bank'; id: string; iban: string };
export async function describeMethods() {
  const methods = (await (await fetch('/payment-methods')).json()) as Method[];
  return methods.map((m) => {
    switch (m.type) {
      case 'card':
        return '**** ' + m.last4;
      case 'bank':
        return m.iban;
    }
  });
}
`,
    },
    reads: ['type', 'last4', 'iban'],
    changes: [
      {
        title: 'renames a field of one variant',
        edits: { 'src/app.ts': [['last4: string', 'lastDigits: string']] },
        expect: 'failed',
        fields: ['last4'],
      },
      {
        title: 'adds a third variant',
        edits: {
          'src/app.ts': [
            ['= Card | Bank;', "= Card | Bank | { type: 'wallet'; id: string; provider: string };"],
          ],
        },
        expect: 'warning',
      },
      {
        title: 'drops a field that the consumer does not know',
        edits: { 'src/app.ts': [['; brand: string', '']] },
        expect: 'passed',
      },
    ],
  },
  {
    name: 'Next.js route handlers and a page in one repository',
    endpoint: 'GET /api/projects/:param',
    api: {
      'package.json': '{ "name": "site", "dependencies": { "next": "16.0.0" } }',
      'tsconfig.json': '{ "compilerOptions": { "baseUrl": ".", "paths": { "@/*": ["./*"] } } }',
      'lib/projects.ts': `export interface Project { slug: string; title: string; owner: { login: string } }
export async function getProject(slug: string): Promise<Project | null> {
  return { slug, title: 'Demo', owner: { login: 'ada' } };
}
`,
      'app/api/projects/[slug]/route.ts': `import { NextResponse } from 'next/server';
import { getProject } from '@/lib/projects';
export async function GET(_request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const project = await getProject(slug);
  if (!project) return NextResponse.json({ error: 'not_found' }, { status: 404 });
  return NextResponse.json({ slug: project.slug, title: project.title, owner: project.owner.login });
}
`,
      'app/projects/view.tsx': `'use client';
import { useEffect, useState } from 'react';
export function ProjectView({ slug }: { slug: string }) {
  const [project, setProject] = useState<{ title: string; owner: string } | null>(null);
  useEffect(() => {
    fetch(\`/api/projects/\${slug}\`)
      .then((r) => r.json())
      .then((json) => setProject(json));
  }, [slug]);
  if (!project) return null;
  return <h1>{project.title} by {project.owner}</h1>;
}
`,
    },
    reads: ['title', 'owner'],
    changes: [
      {
        title: 'sends the owner as an object',
        edits: {
          'app/api/projects/[slug]/route.ts': [
            ['owner: project.owner.login', 'owner: project.owner'],
          ],
        },
        expect: 'failed',
        fields: ['owner'],
        cites: ['app/projects/view.tsx'],
      },
      {
        title: 'renames a field on both sides together',
        edits: {
          'app/api/projects/[slug]/route.ts': [['title: project.title', 'name: project.title']],
          'app/projects/view.tsx': [
            ['{ title: string; owner', '{ name: string; owner'],
            ['{project.title}', '{project.name}'],
          ],
        },
        expect: 'passed',
      },
      {
        title: 'renames a field and forgets the page',
        edits: {
          'app/api/projects/[slug]/route.ts': [['title: project.title', 'name: project.title']],
        },
        expect: 'failed',
        fields: ['title'],
      },
    ],
  },
  {
    name: 'shared DTO package in a workspace',
    endpoint: 'GET /api/me',
    api: {
      'package.json': '{ "name": "root", "private": true, "workspaces": ["apps/*", "packages/*"] }',
      'packages/contracts/package.json': '{ "name": "@acme/contracts", "main": "src/index.ts" }',
      'packages/contracts/src/index.ts': `export * from './me';
`,
      'packages/contracts/src/me.ts': `export interface MeDto {
  id: string;
  displayName: string;
  roles: Array<'admin' | 'member'>;
  organisation: { id: string; name: string } | null;
}
`,
      'apps/server/package.json':
        '{ "name": "@acme/server", "dependencies": { "express": "5", "@acme/contracts": "*" } }',
      'apps/server/src/main.ts': `import express from 'express';
import type { MeDto } from '@acme/contracts';
const app = express();
app.get('/api/me', (_req, res) => {
  const me: MeDto = { id: '1', displayName: 'Ada', roles: ['admin'], organisation: null };
  res.json(me);
});
`,
      'apps/client/package.json':
        '{ "name": "@acme/client", "dependencies": { "@acme/contracts": "*" } }',
      'apps/client/src/session.ts': `import type { MeDto } from '@acme/contracts';
export const fetchMe = (): Promise<MeDto> => fetch('/api/me').then((r) => r.json());
`,
      'apps/client/src/Header.tsx': `import { useEffect, useState } from 'react';
import type { MeDto } from '@acme/contracts';
import { fetchMe } from './session';
export function Header() {
  const [me, setMe] = useState<MeDto>();
  useEffect(() => void fetchMe().then(setMe), []);
  if (!me) return null;
  return (
    <header>
      {me.displayName} {me.roles.includes('admin') && <b>Admin</b>}
      <span>{me.organisation?.name}</span>
    </header>
  );
}
`,
    },
    reads: ['displayName', 'roles', 'organisation', 'organisation.name'],
    changes: [
      {
        title: 'renames the DTO field and every use of it',
        edits: {
          'packages/contracts/src/me.ts': [['displayName', 'fullName']],
          'apps/server/src/main.ts': [['displayName', 'fullName']],
          'apps/client/src/Header.tsx': [['me.displayName', 'me.fullName']],
        },
        expect: 'passed',
      },
      {
        title: 'renames the DTO field but forgets the client',
        edits: {
          'packages/contracts/src/me.ts': [['displayName', 'fullName']],
          'apps/server/src/main.ts': [['displayName', 'fullName']],
        },
        expect: 'failed',
        fields: ['displayName'],
        cites: ['apps/client/src/Header.tsx'],
      },
      {
        title: 'renames the field in the server only',
        edits: {
          'apps/server/src/main.ts': [
            ['const me: MeDto = {', 'const me = {'],
            ['displayName', 'fullName'],
          ],
        },
        expect: 'failed',
        fields: ['displayName'],
      },
      {
        title: 'adds an optional field to the DTO',
        edits: {
          'packages/contracts/src/me.ts': [
            ['  id: string;\n', '  id: string;\n  avatarUrl?: string;\n'],
          ],
        },
        expect: 'passed',
      },
    ],
  },
];
