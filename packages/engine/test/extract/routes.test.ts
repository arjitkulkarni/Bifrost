import { describe, expect, it } from 'vitest';
import type { FileMap } from '../../src/types';
import { endpoint, extract } from './helpers';

/** Which endpoints exist and under which path, for the ways people structure Express apps. */

const routes = (files: FileMap): string[] =>
  extract(files)
    .endpoints.map((e) => `${e.method} ${e.path}`)
    .sort();
const ROUTER = `import { Router } from 'express';\n`;

describe('route registration', () => {
  it('supports every verb, route() chains, arrays of paths and middleware', () => {
    expect(
      routes({
        'src/app.ts': `
import express from 'express';
const app = express();
const auth = (req, res, next) => next();
app.get('/a', auth, [auth], (req, res) => res.json({}));
app.post('/a', (req, res) => res.json({}));
app.put('/a', (req, res) => res.json({}));
app.patch('/a', (req, res) => res.json({}));
app.delete('/a', (req, res) => res.json({}));
app.head('/a', (req, res) => res.end());
app.options('/a', (req, res) => res.end());
app.route('/b/:id').get((req, res) => res.json({})).put((req, res) => res.json({}));
app.get(['/c', '/d'], (req, res) => res.json({}));
`,
      }),
    ).toEqual([
      'DELETE /a',
      'GET /a',
      'GET /b/:param',
      'GET /c',
      'GET /d',
      'HEAD /a',
      'OPTIONS /a',
      'PATCH /a',
      'POST /a',
      'PUT /a',
      'PUT /b/:param',
    ]);
  });

  it('normalises parameters, patterns, duplicate slashes and trailing slashes', () => {
    const model = extract({
      'src/app.ts': `import express from 'express';
const app = express();
app.get('/users/:userId/posts/:postId/', (req, res) => res.json({}));
app.get('//double//slash', (req, res) => res.json({}));
app.get('/items/:id(\\\\d+)', (req, res) => res.json({}));
`,
    });
    expect(model.endpoints.map((e) => e.path).sort()).toEqual([
      '/double/slash',
      '/items/:param',
      '/users/:param/posts/:param',
    ]);
  });

  it('expands an optional parameter into both paths', () => {
    expect(
      routes({
        'src/app.ts': `import express from 'express';
const app = express();
app.get('/report/:year?', (req, res) => res.json({}));`,
      }),
    ).toEqual(['GET /report', 'GET /report/:param']);
  });

  it('reads constants, enums and template strings in paths', () => {
    expect(
      routes({
        'src/paths.ts': `export const USERS = '/users';\nexport enum Path { Teams = '/teams' }\nexport const V1 = '/v1' as const;`,
        'src/app.ts': `import express from 'express';
import { USERS, Path, V1 } from './paths';
const app = express();
app.get(USERS, (req, res) => res.json({}));
app.get(Path.Teams, (req, res) => res.json({}));
app.get(\`\${V1}/things\`, (req, res) => res.json({}));
app.get(V1 + USERS + '/:id', (req, res) => res.json({}));`,
      }),
    ).toEqual(['GET /teams', 'GET /users', 'GET /v1/things', 'GET /v1/users/:param']);
  });

  it('reports a computed path instead of guessing it', () => {
    const model = extract({
      'src/app.ts': `import express from 'express';
const app = express();
app.get(process.env.HEALTH_PATH, (req, res) => res.json({}));
app.get(getPath(), (req, res) => res.json({}));
app.get(/^\\/re/, (req, res) => res.json({}));
app.get('/ok', (req, res) => res.json({}));`,
    });
    expect(model.endpoints.map((e) => e.path)).toEqual(['/ok']);
    expect(
      model.diagnostics.filter((d) => d.code === 'dynamic_route').map((d) => d.location?.line),
    ).toEqual([3, 4, 5]);
  });

  it('is not confused by settings, Maps, clients and other objects with a get method', () => {
    expect(
      routes({
        'src/app.ts': `import express from 'express';
import axios from 'axios';
const app = express();
app.get('env');
const cache = new Map();
cache.get('/not/a/route');
axios.get('/api/users');
const router = { get: (path, fn) => fn };
router.get('/also/not', (req, res) => res.json({}));`,
      }),
    ).toEqual([]);
  });
});

describe('mounting across files', () => {
  it.each([
    [
      'named export',
      `export const users = Router();\nusers.get('/:id', (q, res) => res.json({}));`,
      `import { users } from './users';`,
    ],
    [
      'default export',
      `const router = Router();\nrouter.get('/:id', (q, res) => res.json({}));\nexport default router;`,
      `import users from './users';`,
    ],
    [
      'renamed import',
      `export const r = Router();\nr.get('/:id', (q, res) => res.json({}));`,
      `import { r as users } from './users';`,
    ],
    [
      'export list',
      `const r = Router();\nr.get('/:id', (q, res) => res.json({}));\nexport { r as users };`,
      `import { users } from './users';`,
    ],
    [
      'namespace import',
      `export const router = Router();\nrouter.get('/:id', (q, res) => res.json({}));`,
      `import * as ns from './users';\nconst users = ns.router;`,
    ],
  ])('%s', (_style, users, importLine) => {
    expect(
      routes({
        'src/users.ts': ROUTER + users,
        'src/app.ts': `import express from 'express';\n${importLine}\nconst app = express();\napp.use('/api/users', users);`,
      }),
    ).toEqual(['GET /api/users/:param']);
  });

  it('follows re-exports through an index file', () => {
    expect(
      routes({
        'src/routes/users.ts': `${ROUTER}const router = Router();\nrouter.get('/', (q, res) => res.json([]));\nexport default router;`,
        'src/routes/index.ts': `export { default as usersRouter } from './users';\nexport * from './teams';`,
        'src/routes/teams.ts': `${ROUTER}export const teamsRouter = Router();\nteamsRouter.get('/', (q, res) => res.json([]));`,
        'src/app.ts': `import express from 'express';
import { usersRouter, teamsRouter } from './routes';
const app = express();
app.use('/users', usersRouter);
app.use('/teams', teamsRouter);`,
      }),
    ).toEqual(['GET /teams', 'GET /users']);
  });

  it('handles CommonJS modules, inline require and factories', () => {
    expect(
      routes({
        'src/users.js': `const express = require('express');
const router = express.Router();
router.get('/:id', (req, res) => res.json({ id: 1 }));
module.exports = router;`,
        'src/teams.js': `const { Router } = require('express');
module.exports = (deps) => {
  const router = Router();
  router.get('/', (req, res) => res.json([]));
  return router;
};`,
        'src/register.js': `module.exports = function (app) {
  app.post('/registered', (req, res) => res.json({ ok: true }));
};`,
        'src/app.js': `const express = require('express');
const app = express();
app.use('/users', require('./users'));
app.use('/teams', require('./teams')({ db: 1 }));
require('./register')(app);
module.exports = app;`,
      }),
    ).toEqual(['GET /teams', 'GET /users/:param', 'POST /registered']);
  });

  it('joins prefixes of nested routers and of several use() arguments', () => {
    expect(
      routes({
        'src/comments.ts': `${ROUTER}export const comments = Router({ mergeParams: true });\ncomments.get('/:commentId', (q, res) => res.json({}));`,
        'src/posts.ts': `${ROUTER}import { comments } from './comments';
export const posts = Router();
posts.get('/', (q, res) => res.json([]));
posts.use('/:postId/comments', comments);`,
        'src/app.ts': `import express, { Router } from 'express';
import { posts } from './posts';
const app = express();
const api = Router();
const noop = (q, s, n) => n();
api.use('/posts', noop, posts);
app.use('/api/v1', noop, api);`,
      }),
    ).toEqual(['GET /api/v1/posts', 'GET /api/v1/posts/:param/comments/:param']);
  });

  it('lists a router mounted twice under both prefixes', () => {
    expect(
      routes({
        'src/app.ts': `import express, { Router } from 'express';
const app = express();
const r = Router();
r.get('/x', (q, res) => res.json({}));
app.use('/v1', r);
app.use('/v2', r);`,
      }),
    ).toEqual(['GET /v1/x', 'GET /v2/x']);
  });

  it('unrolls tables of routes without mixing their paths', () => {
    expect(
      routes({
        'src/a.ts': `${ROUTER}export const a = Router();\na.get('/one', (q, res) => res.json({}));`,
        'src/b.ts': `${ROUTER}export const b = Router();\nb.get('/two', (q, res) => res.json({}));`,
        'src/app.ts': `import express from 'express';
import { a } from './a';
import { b } from './b';
const app = express();
const table = [{ path: '/a', route: a }, { path: '/b', route: b }];
table.forEach((entry) => app.use(entry.path, entry.route));`,
      }),
    ).toEqual(['GET /a/one', 'GET /b/two']);
  });

  it('finds routers inside classes and app factories', () => {
    expect(
      routes({
        'src/controller.ts': `${ROUTER}export class UserController {
  public router = Router();
  constructor() { this.router.get('/:id', this.show); }
  show(req, res) { res.json({ id: 'x' }); }
}`,
        'src/server.ts': `import express from 'express';
import { UserController } from './controller';
export class Server {
  app = express();
  constructor() { this.app.use('/users', new UserController().router); }
}`,
      }),
    ).toEqual(['GET /users/:param']);
  });

  it('follows re-exports and mounts through workspace packages and path aliases', () => {
    expect(
      routes({
        'package.json': '{"name":"root","workspaces":["packages/*","apps/*"]}',
        'packages/routes/package.json': '{"name":"@acme/routes","main":"src/index.ts"}',
        'packages/routes/src/index.ts': `${ROUTER}export const shared = Router();\nshared.get('/s', (q, res) => res.json({}));`,
        'apps/api/package.json': '{"name":"@acme/api"}',
        'apps/api/tsconfig.json':
          '{"compilerOptions":{"baseUrl":".","paths":{"@app/*":["src/*"]}}}',
        'apps/api/src/local.ts': `${ROUTER}export const local = Router();\nlocal.get('/l', (q, res) => res.json({}));`,
        'apps/api/src/app.ts': `import express from 'express';
import { shared } from '@acme/routes';
import { local } from '@app/local';
const app = express();
app.use('/shared', shared);
app.use('/local', local);`,
      }),
    ).toEqual(['GET /local/l', 'GET /shared/s']);
  });
});

describe('routers without a visible mount', () => {
  const router = `${ROUTER}export const users = Router();\nusers.get('/users/:id', (q, res) => res.json({ id: 1 }));`;

  it('uses the configured base path, which answers the question', () => {
    const model = extract({
      'bifrost.config.json': JSON.stringify({
        components: [
          { id: 'api', name: 'API', kind: 'backend', paths: ['src/**'], apiBasePath: '/api' },
        ],
      }),
      'src/users.ts': router,
    });
    expect(endpoint(model, 'GET /api/users/:param').componentKey).toBe('api');
    expect(model.diagnostics).toEqual([]);
  });

  it('keeps the bare path with a diagnostic when nothing is configured', () => {
    const model = extract({ 'src/users.ts': router });
    expect(model.endpoints.map((e) => e.path)).toEqual(['/users/:param']);
    expect(model.diagnostics.some((d) => d.code === 'dynamic_route')).toBe(true);
  });
});

describe('what is not an endpoint', () => {
  it('ignores routes of test files, fixtures and migrations', () => {
    const app = `import express from 'express';\nconst app = express();\napp.get('/fake', (q, res) => res.json({}));`;
    expect(
      routes({
        'src/app.test.ts': app,
        'test/helpers/server.ts': app,
        'src/__mocks__/server.ts': app,
        'migrations/1-x.js': app,
      }),
    ).toEqual([]);
  });
});
