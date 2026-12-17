import { graphBuilder } from './graphBuilder';

/** Customer platform: the acme/customer-api service and the acme/customer-web app that reads it. */

export const API = 'acme/customer-api';
export const WEB = 'acme/customer-web';

const g = graphBuilder();
g.repository(API);
g.repository(WEB);

const api = g.component(API, 'api', 'Customer API', 'backend', 'high', ['src/**', 'migrations/**']);
const web = g.component(WEB, 'web', 'Customer web app', 'frontend', 'high', [
  'src/api/**',
  'src/pages/**',
  'src/components/**',
]);
const admin = g.component(WEB, 'admin', 'Session admin', 'frontend', 'medium', ['src/admin/**']);

const app = g.module(api, 'src/app.ts');
const usersRoute = g.module(api, 'src/routes/users.ts');
const sessionsRoute = g.module(api, 'src/routes/sessions.ts');
const userService = g.module(api, 'src/services/userService.ts');
const sessionService = g.module(api, 'src/services/sessionService.ts');
const userModel = g.module(api, 'src/models/User.ts');
g.link(app, 'imports', usersRoute, { line: 6 });
g.link(app, 'imports', sessionsRoute, { line: 7 });
g.link(usersRoute, 'imports', userService, { line: 9 });
g.link(sessionsRoute, 'imports', sessionService, { line: 5 });
g.link(userService, 'imports', userModel, { line: 11 });

const users = g.collection(api, 'users');
const sessions = g.collection(api, 'sessions');
g.link(userModel, 'reads', users, { line: 31, extractor: 'mongoose-models' });
g.link(sessionService, 'reads', sessions, { line: 22 });
g.link(sessionService, 'writes', sessions, { line: 34 });
g.migration(api, 'migrations/20261201000000-create-users.js', users);
const renameMigration = g.migration(api, 'migrations/20261212090000-rename-user-name.js', users);

const listUsers = g.endpoint(api, 'GET', '/api/users', [[usersRoute, 13]]);
const getUser = g.endpoint(api, 'GET', '/api/users/:id', [[usersRoute, 20]]);
const createSession = g.endpoint(api, 'POST', '/api/sessions', [[sessionsRoute, 11]]);
const listSessions = g.endpoint(api, 'GET', '/api/sessions', [[sessionsRoute, 29]]);

g.envVar(api, 'SESSION_SECRET', [[sessionService, 8]]);
g.envVar(api, 'SESSION_SECRET_PREVIOUS', [[sessionService, 9]]);
g.testSuite(api, 'tests/userService.test.ts', [userService]);
g.testSuite(api, 'tests/sessions.test.ts', [sessionsRoute, sessionService]);
g.environment(API, 'production', [api]);

const client = g.module(web, 'src/api/client.ts');
const usersClient = g.module(web, 'src/api/users.ts');
const listPage = g.module(web, 'src/pages/CustomerListPage.tsx');
const customerPage = g.module(web, 'src/pages/CustomerPage.tsx');
const signInPage = g.module(web, 'src/pages/SignInPage.tsx');
const sessionsPage = g.module(admin, 'src/admin/SessionsPage.tsx');
g.link(usersClient, 'imports', client, { line: 1 });
g.link(listPage, 'imports', usersClient, { line: 3 });
g.link(customerPage, 'imports', usersClient, { line: 4 });
g.link(usersClient, 'consumes', listUsers, { line: 11 });
g.link(usersClient, 'consumes', getUser, { line: 16 });
g.link(signInPage, 'consumes', createSession, { line: 19 });
g.link(sessionsPage, 'consumes', listSessions, {
  line: 14,
  confidence: 'inferred',
  note: 'The URL is built from a base path variable, so the match is by suffix.',
});
g.envVar(web, 'VITE_API_URL', [[client, 3]]);
g.testSuite(web, 'src/api/users.test.ts', [usersClient]);

export const CUSTOMER = {
  key: 'customer',
  name: 'Customer platform',
  slug: 'customer-platform',
  description: 'Accounts and sign-in. The web app reads user and session responses from the API.',
  createdDaysAgo: 205,
  limitations: [
    'acme/customer-web builds one URL from a variable (src/admin/SessionsPage.tsx:14). That edge is matched by suffix.',
  ],
  ...g.build(),
  ids: {
    api,
    web,
    admin,
    usersRoute,
    userService,
    userModel,
    sessionService,
    sessionsRoute,
    users,
    renameMigration,
    listUsers,
    getUser,
    createSession,
    usersClient,
    customerPage,
    listPage,
    signInPage,
    sessionsPage,
  },
};
