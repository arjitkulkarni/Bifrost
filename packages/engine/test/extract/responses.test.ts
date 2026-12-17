import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { endpoint, extract, structure } from './helpers';

/** Response shapes: what a successful call to the endpoint can receive as JSON. */

const PRELUDE = `import express from 'express';\nconst app = express();\n`;

function respond(body: string, files: FileMap = {}) {
  const model = extract({ 'src/app.ts': PRELUDE + body, ...files });
  const found = endpoint(model, 'GET /x');
  return { found, model, shape: structure(found.response) };
}

const shapeOf = (body: string, files?: FileMap): unknown => respond(body, files).shape;

describe('inferred responses', () => {
  it('reads object literals, nested objects and arrays', () => {
    expect(
      shapeOf(
        `app.get('/x', (req, res) => res.json({ a: 1, b: 'x', c: true, d: null, e: { f: [1, 2] }, g: [{ h: 'y' }] }));`,
      ),
    ).toEqual({
      a: 'number',
      b: 'string',
      c: 'boolean',
      d: 'null',
      e: { f: ['number'] },
      g: [{ h: 'string' }],
    });
  });

  it('applies JSON serialisation: dates become strings, functions and undefined disappear', () => {
    expect(
      shapeOf(`
interface Row { at: Date; run: () => void; gone: undefined; maybe?: number; either: string | undefined; tag: symbol }
declare const row: Row;
app.get('/x', (req, res) => res.json(row));`),
    ).toEqual({ at: 'string', 'maybe?': 'number', 'either?': 'string' });
  });

  it('honours toJSON', () => {
    expect(
      shapeOf(`
class Money { constructor(private cents: number) {} toJSON() { return { amount: this.cents, currency: 'EUR' }; } }
app.get('/x', (req, res) => res.json({ price: new Money(5) }));`),
    ).toEqual({ price: { amount: 'number', currency: 'string' } });
  });

  it('follows async services in other files and reports them as dependencies', () => {
    const { found, shape } = respond(
      `import { load } from './service';
app.get('/x', async (req, res) => { const user = await load(req.params.id); res.json({ data: user }); });`,
      {
        'src/service.ts': `import type { User } from './types';\nimport { mapUser } from './mapper';\nexport async function load(id: string): Promise<User> { return mapUser({ id }); }`,
        'src/mapper.ts': `import type { User } from './types';\nexport const mapUser = (row: { id: string }): User => ({ id: row.id, name: 'x' });`,
        'src/types.ts': `export interface User { id: string; name: string }`,
      },
    );
    expect(shape).toEqual({ data: { id: 'string', name: 'string' } });
    // `load` declares what it returns, so the mapper behind it cannot change the contract.
    expect(found.responseDependsOn).toEqual(['src/app.ts', 'src/service.ts', 'src/types.ts']);
    expect(found.response?.properties?.data?.shape.properties?.name?.location).toMatchObject({
      file: 'src/types.ts',
      line: 1,
    });
  });

  it('follows undeclared results to the code that builds them', () => {
    const { found, shape } = respond(
      `import { load } from './service';
app.get('/x', async (req, res) => { res.json(await load(req.params.id)); });`,
      {
        'src/service.ts': `import { mapUser } from './mapper';\nexport async function load(id: string) { return mapUser({ id }); }`,
        'src/mapper.ts': `export const mapUser = (row: { id: string }) => ({ id: row.id, name: 'x' });`,
        'src/unrelated.ts': `export const x = 1;`,
      },
    );
    expect(shape).toEqual({ id: 'string', name: 'string' });
    expect(found.responseDependsOn).toEqual(['src/app.ts', 'src/mapper.ts', 'src/service.ts']);
  });

  it('works in untyped JavaScript with spreads, overrides and deletions by destructuring', () => {
    const model = extract({
      'src/app.js': `const express = require('express');
const app = express();
const base = { id: 1, secret: 'x', name: 'n' };
app.get('/x', (req, res) => {
  const { secret, ...safe } = base;
  res.json({ ...safe, name: 5, extra: [] });
});`,
    });
    expect(structure(endpoint(model, 'GET /x').response)).toMatchObject({
      id: 'number',
      name: 'number',
    });
    expect(structure(endpoint(model, 'GET /x').response)).not.toHaveProperty('secret');
  });

  it('keeps optional spreads optional', () => {
    expect(
      shapeOf(`declare const admin: boolean;
app.get('/x', (req, res) => res.json({ id: 1, ...(admin ? { role: 'admin' } : {}) }));`),
    ).toEqual({ id: 'number', 'role?': 'string' });
  });

  it('understands map, filter, sort, find, Promise.all and Object.fromEntries style helpers', () => {
    expect(
      shapeOf(`
interface Row { id: number; at: Date; hidden: string }
declare function rows(): Promise<Row[]>;
declare function count(): Promise<number>;
app.get('/x', async (req, res) => {
  const [list, total] = await Promise.all([rows(), count()]);
  const items = list.filter((r) => r.id > 1).sort((a, b) => a.id - b.id).map((r) => ({ id: r.id, at: r.at }));
  res.json({ items, total, first: list.find((r) => r.id === 1)?.id ?? null });
});`),
    ).toEqual({
      items: [{ id: 'number', at: 'string' }],
      total: 'number',
      first: { anyOf: expect.arrayContaining(['null', 'number']) },
    });
  });

  it('resolves utility and generic types', () => {
    expect(
      shapeOf(`
interface User { id: string; name: string; password: string; age?: number }
interface Page<T> { items: T[]; next: string | null }
declare const page: Page<Omit<User, 'password'>>;
declare const patch: Partial<Pick<User, 'name'>>;
app.get('/x', (req, res) => res.json({ page, patch }));`),
    ).toEqual({
      page: {
        items: [{ id: 'string', name: 'string', 'age?': 'number' }],
        next: { anyOf: expect.arrayContaining(['null', 'string']) },
      },
      patch: { 'name?': 'string' },
    });
  });
});

describe('which sends count as success', () => {
  it('unions successful branches and drops error statuses', () => {
    const shape = shapeOf(`
app.get('/x', (req, res) => {
  if (req.query.a) return res.status(400).json({ error: 'bad' });
  if (req.query.b) { res.status(404); return res.json({ error: 'missing' }); }
  if (req.query.c) return res.status(201).json({ created: true });
  if (req.query.d) return res.status(Status.Conflict).send({ conflict: true });
  return res.json({ id: 1 });
});
enum Status { Conflict = 409 }`) as { anyOf: unknown[] };
    expect(shape.anyOf).toHaveLength(2);
    expect(shape.anyOf).toEqual(expect.arrayContaining([{ created: 'boolean' }, { id: 'number' }]));
  });

  it('treats res.send of an object as JSON and catch blocks with dynamic status as errors', () => {
    expect(
      shapeOf(`
app.get('/x', async (req, res) => {
  try { res.send({ id: 1 }); }
  catch (err) { res.status(err.status || 500).json({ message: err.message }); }
});`),
    ).toEqual({ id: 'number' });
  });

  it('records an empty success as null', () => {
    const { found } = respond(`app.get('/x', (req, res) => { res.status(204).end(); });`);
    expect(found).toMatchObject({ response: { kind: 'null' }, responseSource: 'inferred' });
    expect(respond(`app.get('/x', (req, res) => res.sendStatus(204));`).found.response).toEqual({
      kind: 'null',
    });
  });

  it('does not attribute sends of nested route handlers or next(err) to the route', () => {
    const { found, model } = respond(`app.get('/x', (req, res, next) => next(new Error('x')));`);
    expect(found.responseSource).toBe('unknown');
    expect(model.diagnostics.some((d) => d.code === 'unknown_response_type')).toBe(true);
  });
});

describe('handlers and wrappers', () => {
  it.each([
    [
      'asyncHandler',
      `const asyncHandler = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
app.get('/x', asyncHandler(async (req, res) => { res.json({ id: 1 }); }));`,
    ],
    [
      'controller object',
      `const controller = { show: (req, res) => res.json({ id: 1 }) };
app.get('/x', controller.show);`,
    ],
    [
      'class method',
      `class C { show(req, res) { this.reply(res); } reply(res) { res.json({ id: 1 }); } }
const c = new C();
app.get('/x', c.show.bind(c));`,
    ],
    [
      'response helper',
      `const ok = (res, data) => res.status(200).json(data);
app.get('/x', (req, res) => ok(res, { id: 1 }));`,
    ],
    [
      'handler that returns the body',
      `const handle = (fn) => async (req, res) => { const result = await fn(req); res.json(result); };
app.get('/x', handle(async (req) => ({ id: 1 })));`,
    ],
    [
      'external wrapper',
      `import asyncHandler from 'express-async-handler';
app.get('/x', asyncHandler(async (req, res) => { res.json({ id: 1 }); }));`,
    ],
  ])('%s', (_name, code) => {
    expect(shapeOf(code)).toEqual({ id: 'number' });
  });

  it('keeps the envelopes of two uses of one helper apart', () => {
    const model = extract({
      'src/app.ts': `${PRELUDE}
const ok = (res, data) => res.json({ success: true, data });
app.get('/x', (req, res) => ok(res, { id: 1 }));
app.get('/y', (req, res) => ok(res, [{ name: 'n' }]));`,
    });
    expect(structure(endpoint(model, 'GET /x').response)).toEqual({
      success: 'boolean',
      data: { id: 'number' },
    });
    expect(structure(endpoint(model, 'GET /y').response)).toEqual({
      success: 'boolean',
      data: [{ name: 'string' }],
    });
  });
});

describe('declared responses', () => {
  it.each([
    [
      'generic Response with a typed value',
      `import type { Request, Response } from 'express';
app.get('/x', (req: Request, res: Response<User | { error: string }>) => { res.json({ id: '1', name: 'n' }); });`,
    ],
    [
      'RequestHandler',
      `import type { RequestHandler } from 'express';
const show: RequestHandler<{ id: string }, User> = (req, res) => { res.json(load()); };
app.get('/x', show);`,
    ],
    [
      'generic Request',
      `import type { Request, Response } from 'express';
app.get('/x', (req: Request<{ id: string }, User>, res: Response) => { res.json(load()); });`,
    ],
    [
      'generic Response',
      `import type { Request, Response } from 'express';
app.get('/x', (req: Request, res: Response<User>) => { res.json(load()); });`,
    ],
    ['assertion', `app.get('/x', (req, res) => { res.json(load() as User); });`],
    [
      'variable annotation',
      `app.get('/x', (req, res) => { const user: User = load(); res.json(user); });`,
    ],
    [
      'satisfies',
      `app.get('/x', (req, res) => { res.json({ id: '1', name: 'n' } satisfies User); });`,
    ],
  ])('%s', (_name, code) => {
    const { found, shape } = respond(
      `interface User { id: string; name: string }\ndeclare function load(): any;\n${code}`,
    );
    expect(shape).toEqual({ id: 'string', name: 'string' });
    expect(['declared', 'inferred']).toContain(found.responseSource);
  });
});

describe('honesty about unknown types', () => {
  it.each([
    ['any', `declare const value: any;\napp.get('/x', (req, res) => res.json(value));`],
    ['unknown', `declare const value: unknown;\napp.get('/x', (req, res) => res.json(value));`],
    [
      'an external package',
      `import { load } from 'some-sdk';\napp.get('/x', async (req, res) => res.json(await load()));`,
    ],
    [
      'a Mongoose document',
      `import mongoose from 'mongoose';
const User = mongoose.model('User', new mongoose.Schema({ name: String }));
app.get('/x', async (req, res) => res.json(await User.findById(1)));`,
    ],
    [
      'one unknown branch of several',
      `declare const value: any;
app.get('/x', (req, res) => { if (req.query.a) return res.json({ id: 1 }); return res.json(value); });`,
    ],
    [
      'a Record',
      `declare const value: Record<string, number>;\napp.get('/x', (req, res) => res.json(value));`,
    ],
  ])('%s is unknown with a diagnostic, never an empty object', (_name, code) => {
    const { found, model } = respond(code);
    expect(found.response).toEqual({ kind: 'unknown' });
    expect(found.responseSource).toBe('unknown');
    expect(model.diagnostics.filter((d) => d.code === 'unknown_response_type')).toHaveLength(1);
  });

  it('keeps known fields next to an unknown one', () => {
    const { shape, model } = respond(
      `declare const value: any;\napp.get('/x', (req, res) => res.json({ id: 1, payload: value }));`,
    );
    expect(shape).toEqual({ id: 'number', payload: 'unknown' });
    expect(model.diagnostics.filter((d) => d.code === 'unknown_response_type')).toHaveLength(1);
  });
});
