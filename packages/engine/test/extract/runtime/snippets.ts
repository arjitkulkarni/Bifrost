/**
 * Request handlers in plain JavaScript, the hardest case for a static reader: no declared types,
 * and objects that are completed, cut down and passed around before they are sent. Each snippet is
 * the body of `async (req, res) => { ... }` and can use the names in `SETUP`.
 */

export const SETUP = `const rows = [
  { id: 1, name: 'Ada', email: 'a@x', secret: 's', tags: ['t'], at: new Date(0), owner: { id: 7, name: 'O', secret: 'q' } },
  { id: 2, name: 'Bob', email: null, secret: 's', tags: [], at: new Date(0), owner: { id: 8, name: 'P', secret: 'q' } },
];
const one = async () => structuredClone(rows[0]);
const all = async () => structuredClone(rows);
const pick = (o, ks) => Object.fromEntries(ks.map((k) => [k, o[k]]));
const omit = (o, ks) => Object.fromEntries(Object.entries(o).filter(([k]) => !ks.includes(k)));
const ok = (res, data, meta) => res.status(200).json({ success: true, data, ...(meta ? { meta } : {}) });
const toDto = (u) => ({ id: u.id, label: u.name, owner: toOwner(u.owner) });
const toOwner = ({ secret, ...rest }) => rest;
class Dto {
  constructor(u) { this.id = u.id; this.name = u.name; this._x = 1; }
  get upper() { return this.name.toUpperCase(); }
  toPlain() { return { id: this.id }; }
}
class Json {
  constructor(u) { this.u = u; }
  toJSON() { return { id: this.u.id, kind: 'json' }; }
}
class Base { constructor() { this.base = 1; } }
class Sub extends Base { extra = 2; constructor(u) { super(); this.id = u.id; } }
const base = { v: 1, list: [] };`;

/** The engine describes what these send. */
export const DESCRIBED: Record<string, string> = {
  plain: `res.json(await one());`,
  list: `res.json(await all());`,
  dto: `res.json(toDto(await one()));`,
  'dto list': `res.json((await all()).map(toDto));`,
  'ok helper': `ok(res, await one());`,
  'ok meta': `ok(res, await all(), { total: 2 });`,
  'rest out': `const { secret, ...safe } = await one(); res.json(safe);`,
  'nested rest': `const u = await one(); const { secret, ...owner } = u.owner; res.json({ ...u, owner });`,
  'delete key': `const u = await one(); delete u.secret; res.json(u);`,
  'delete nested': `const u = await one(); delete u.owner.secret; res.json(u);`,
  'delete alias': `const u = await one(); const v = u; delete v.secret; res.json(u);`,
  'delete nested alias': `const u = await one(); const o = u.owner; delete o.secret; res.json(u);`,
  'delete destructured': `const u = await one(); const { owner } = u; delete owner.secret; res.json(u);`,
  'for of delete': `const us = await all(); for (const u of us) { delete u.secret; } res.json(us);`,
  'for in delete': `const u = await one(); for (const k in u) { if (k === 'secret') delete u[k]; } res.json(u);`,
  'undefined spread': `const u = await one(); res.json({ ...u, secret: undefined });`,
  'undefined assign': `const u = await one(); u.secret = undefined; res.json(u);`,
  'reduce push': `res.json((await all()).reduce((acc, u) => { acc.push({ id: u.id }); return acc; }, []));`,
  'reduce obj': `res.json((await all()).reduce((acc, u) => { acc.names.push(u.name); acc.count += 1; return acc; }, { names: [], count: 0 }));`,
  'push loop': `const out = []; for (const u of await all()) out.push({ id: u.id }); res.json(out);`,
  'push if': `const out = { items: [] }; const us = await all(); us.forEach((u) => { if (u.email) out.items.push({ id: u.id, email: u.email }); else out.items.push({ id: u.id }); }); res.json(out);`,
  'push then add': `const out = []; for (const u of await all()) { const row = { id: u.id }; row.name = u.name; out.push(row); } res.json(out);`,
  'push alias': `const out = {}; const items = []; out.items = items; items.push({ id: 1 }); res.json(out);`,
  'push init': `const out = [{ id: 1 }]; out.push({ id: 2, more: true }); res.json(out);`,
  'spread push': `const out = []; out.push(...(await all())); res.json(out);`,
  concat: `let out = []; out = out.concat(await all()); res.json(out);`,
  'spread list': `res.json([{ id: 0 }, ...(await all())]);`,
  'index assign': `const out = new Array(2); const us = await all(); for (let i = 0; i < 2; i++) out[i] = { id: us[i].id }; res.json(out);`,
  'nested push': `const out = []; for (const u of await all()) { const g = { id: u.id, tags: [] }; for (const t of u.tags) g.tags.push({ t }); out.push(g); } res.json(out);`,
  'map mutate': `res.json((await all()).map((u) => { delete u.secret; u.label = u.name; return u; }));`,
  'map assign': `res.json((await all()).map((u) => Object.assign({}, u, { label: u.name })));`,
  'map spread over': `res.json((await all()).map((u) => ({ ...u, secret: undefined, owner: u.owner.name })));`,
  'for each mutate': `const us = await all(); us.forEach((u) => { u.label = u.name; delete u.secret; }); res.json(us);`,
  'for i mutate': `const us = await all(); for (let i = 0; i < us.length; i++) { delete us[i].secret; us[i].n = i; } res.json(us);`,
  'assign empty': `const b = {}; Object.assign(b, await one()); res.json(b);`,
  'assign inline': `res.json(Object.assign({}, await one(), { x: 1 }));`,
  'let object': `let body = {}; if (rows.length) { body = { id: 1, a: 1 }; } else { body = { id: 2 }; } res.json(body);`,
  'let then set': `let body; body = await one(); body.extra = 1; delete body.secret; res.json(body);`,
  'let null set': `let body = null; body = { id: 1 }; body.name = 'x'; res.json(body);`,
  'cond props': `const body = { id: 1 }; if (rows.length > 5) body.many = true; res.json(body);`,
  'cond spread': `res.json({ id: 1, ...(rows.length > 5 && { many: true }) });`,
  'switch set': `const body = {}; switch (rows.length) { case 2: body.two = 1; break; default: body.other = 1; } res.json(body);`,
  'nested set': `const body = { user: {} }; body.user.id = 1; body.user.deep = { a: 1 }; res.json(body);`,
  'nested set missing': `const body = {}; body.user = {}; body.user.id = 1; res.json(body);`,
  'computed const': `const K = 'full'; const body = { [K]: 1 }; res.json(body);`,
  'class dto': `res.json(new Dto(await one()));`,
  'class plain': `res.json(new Dto(await one()).toPlain());`,
  'class json': `res.json(new Json(await one()));`,
  'class sub': `res.json(new Sub(await one()));`,
  'class list': `res.json((await all()).map((u) => new Dto(u)));`,
  'class json nested': `res.json({ items: (await all()).map((u) => new Json(u)) });`,
  'class spread': `res.json({ ...new Dto(await one()) });`,
  'class mutate': `const d = new Dto(await one()); delete d._x; d.more = 1; res.json(d);`,
  getter: `const u = await one(); res.json({ id: u.id, get label() { return u.name; } });`,
  method: `res.json({ id: 1, fn() { return 1; }, arrow: () => 1, sym: undefined });`,
  freeze: `res.json(Object.freeze({ id: 1 }));`,
  clone: `const b = structuredClone(await one()); delete b.secret; res.json(b);`,
  'map to list': `const m = new Map(); for (const u of await all()) m.set(u.id, { id: u.id }); res.json([...m.values()]);`,
  'map obj': `res.json({ m: new Map([[1, 2]]), s: new Set([1]), d: new Date(0), e: new Error('x'), r: /x/ });`,
  'set list': `res.json([...new Set((await all()).map((u) => u.name))]);`,
  ternary: `const u = await one(); res.json(rows.length > 5 ? { many: true } : { id: u.id });`,
  'logical or': `res.json((rows.length > 5 && { many: 1 }) || { id: 1 });`,
  'chain status': `res.status(201).set('x', 'y').json({ created: true });`,
  send: `res.send({ sent: true });`,
  'promise all': `const [u, us] = await Promise.all([one(), all()]); res.json({ u, count: us.length, first: us[0] });`,
  'then chain': `return one().then((u) => ({ id: u.id })).then((b) => res.json(b));`,
  'then mutate': `return one().then((u) => { delete u.secret; return u; }).then((b) => res.json(b));`,
  iife: `const b = (() => { const x = { id: 1 }; x.y = 2; return x; })(); res.json(b);`,
  'closure set': `const b = { id: 1 }; const add = () => { b.late = 1; }; add(); res.json(b);`,
  'closure never': `const b = { id: 1 }; const add = () => { b.late = 1; }; res.json(b); add();`,
  'helper adds': `const b = { id: 1 }; function enrich(o) { o.more = 1; o.owner = { id: 1 }; return o; } enrich(b); res.json(b);`,
  'helper returns': `const enrich = (o) => ({ ...o, more: 1 }); res.json(enrich({ id: 1 }));`,
  'helper nested': `const strip = (o) => { delete o.owner.secret; }; const u = await one(); strip(u); res.json(u);`,
  shadow: `const u = { id: 1 }; { const u = { id: 1, x: 1 }; delete u.x; void u; } res.json(u);`,
  reassign: `let u = await one(); u = { id: u.id }; res.json(u);`,
  'reassign after delete': `let u = await one(); delete u.secret; u = await one(); res.json(u);`,
  'loop reassign': `let u = { id: 1 }; for (let i = 0; i < 2; i++) { u = { ...u, n: i }; } res.json(u);`,
  'destruct assign': `let a, b; ({ a, b } = { a: 1, b: 2 }); res.json({ a, b });`,
  compound: `const b = { n: 1 }; b.n += 1; b.m ??= 4; b.k ||= 5; res.json(b);`,
  increments: `const b = {}; b.x = 0; b.x++; res.json(b);`,
  fill: `res.json(new Array(2).fill({ id: 1 }));`,
  'array from': `res.json(Array.from({ length: 2 }, (_, i) => ({ i })));`,
  flat: `res.json([[{ a: 1 }], [{ a: 2 }]].flat());`,
  'flat map': `res.json((await all()).flatMap((u) => [{ id: u.id }, { id: 0 }]));`,
  entries: `res.json(Object.entries(await one()).map(([key, value]) => ({ key, value })));`,
  'sort slice': `res.json((await all()).sort((a, b) => a.id - b.id).slice(0, 1));`,
  find: `res.json((await all()).find((u) => u.id === 2));`,
  at: `res.json((await all()).at(-1));`,
  keys: `res.json(Object.keys(await one()));`,
  pop: `const us = await all(); res.json(us.pop());`,
  'shared base': `base.list.push(1); res.json({ ...base, extra: 1 });`,
  'shared mutate': `const b = base; b.v = 2; b.w = 3; res.json(b);`,
  'module cache': `res.json(base);`,
  'try catch': `let b; try { b = { ok: 1 }; } catch (e) { b = { err: 1 }; } res.json(b);`,
  'try throw': `try { null.x; res.json({ a: 1 }); } catch (e) { res.json({ caught: true }); }`,
  labelled: `const b = {}; a: for (const u of rows) { for (const t of u.tags) { b.t = t; break a; } } res.json(b);`,
  'while loop': `const out = []; let i = 0; while (i < 2) { out.push({ i }); i++; } res.json(out);`,
  'getter assign': `const u = await one(); const { name: label, owner: { id: ownerId } } = u; res.json({ label, ownerId });`,
  dflt: `const { missing = 5, name } = await one(); res.json({ missing, name });`,
  args: `function f() { return { n: arguments.length }; } res.json(f(1, 2));`,
  tagged: `res.json({ t: \`a\${1}\`, n: +'1', b: !!1, u: typeof 1, v: void 0, big: Number(1n) });`,
  seq: `res.json((0, { s: 1 }));`,
  'assign expr': `let b; res.json((b = { id: 1 }));`,
  'del in helper return': `const clean = (u) => { const c = { ...u }; delete c.secret; return c; }; res.json((await all()).map(clean));`,
  'del cond': `const u = await one(); if (u.id === 1) delete u.secret; res.json(u);`,
  'del else': `const u = await one(); if (u.id === 1) { u.vip = 1; } else { delete u.secret; } res.json(u);`,
  'set whole': `const b = { user: await one() }; b.user = { id: 1 }; res.json(b);`,
  'set whole 2': `const b = { user: { id: 1, x: 1 } }; b.user = { id: 1 }; b.user.y = 1; res.json(b);`,
  'list of lists': `const b = { rows: [[1, { a: 1 }]] }; res.json(b);`,
};

/** Field names are only known when the code runs, so the engine must say that it does not know. */
export const UNDETERMINED: Record<string, string> = {
  'keys delete': `const u = await one(); for (const k of ['secret', 'email']) delete u[k]; res.json(u);`,
  'keys for each': `const u = await one(); ['secret'].forEach((k) => delete u[k]); res.json(u);`,
  'reflect delete': `const u = await one(); Reflect.deleteProperty(u, 'secret'); res.json(u);`,
  'pick helper': `res.json(pick(await one(), ['id']));`,
  'omit helper': `res.json(omit(await one(), ['secret']));`,
  'entries map': `res.json(Object.fromEntries(Object.entries(await one()).filter(([k]) => k !== 'secret')));`,
  'keys reduce': `const u = await one(); res.json(Object.keys(u).reduce((acc, k) => { if (k !== 'secret') acc[k] = u[k]; return acc; }, {}));`,
  'reduce group': `res.json((await all()).reduce((acc, u) => { (acc[u.name] ||= []).push(u.id); return acc; }, {}));`,
  'assign defaults': `res.json(Object.assign(await one(), { secret: undefined }));`,
  'computed set': `const body = {}; body['a' + 'b'] = 1; res.json(body);`,
  'define property': `const b = { id: 1 }; Object.defineProperty(b, 'x', { value: 1, enumerable: true }); res.json(b);`,
  'define hidden': `const b = { id: 1, x: 2 }; Object.defineProperty(b, 'x', { value: 1, enumerable: false }); res.json(b);`,
  'create proto': `const b = Object.create({ inherited: 1 }); b.own = 1; res.json(b);`,
  'json clone': `const b = JSON.parse(JSON.stringify(await one())); delete b.secret; res.json(b);`,
  'new obj': `const b = new Object(); b.id = 1; res.json(b);`,
};

/** Described wrongly. The compiler types these by the first value; add a fix and move them up. */
export const KNOWN_LIMITS: Record<string, string> = {
  'reduce literal': `res.json((await all()).reduce((acc, u) => ({ ...acc, total: acc.total + 1, last: u.name }), { total: 0 }));`,
  'concat 2': `res.json([{ id: 0 }].concat(await all()));`,
  nullish: `res.json(rows[9] ?? { none: true });`,
  optional: `res.json({ a: rows[0]?.name, b: rows[9]?.name });`,
  swap: `const u = await one(); [u.name, u.email] = [1, 2]; res.json(u);`,
  splice: `const us = await all(); us.splice(0, 1, { only: 1 }); res.json(us);`,
};
