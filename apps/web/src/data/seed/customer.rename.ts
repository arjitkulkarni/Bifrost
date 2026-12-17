import {
  contractCheck,
  environmentCheck,
  migrationCheck,
  previewCheck,
  runnerCheck,
} from './evidence';
import { API, CUSTOMER, WEB } from './customer.graph';
import type { PullSpec } from './pull';

const n = CUSTOMER.ids;
/** GET /api/users/:id as it is on main. */
export const USER_RESPONSE = "{ id: string; name: string; email: string; plan: 'free' | 'pro' }";
const USER_AFTER = "{ id: string; fullName: string; email: string; plan: 'free' | 'pro' }";
const USER_ALIAS =
  "{ id: string; fullName: string; name: string; email: string; plan: 'free' | 'pro' }";

const renameMigration = {
  file: 'migrations/20261212090000-rename-user-name.js',
  operations: [
    {
      kind: 'renameField',
      collection: 'users',
      field: 'name',
      to: 'fullName',
      destructive: false,
      line: 9,
    },
  ],
  hasDown: true,
  destructive: false,
  up: { status: 'passed' as const, documents: 3, durationMs: 41 },
  down: { status: 'passed' as const, documents: 3, durationMs: 38, mismatches: 0 },
};

export const userContract = {
  endpoint: 'GET /api/users/:id',
  producer: { repoKey: API, file: 'src/services/userService.ts', line: 15 },
  before: USER_RESPONSE,
  consumers: [
    {
      repoKey: WEB,
      file: 'src/pages/CustomerPage.tsx',
      line: 31,
      reads: 'user.name',
      code: '<h1>{user.name}</h1>',
    },
    {
      repoKey: WEB,
      file: 'src/pages/CustomerListPage.tsx',
      line: 24,
      reads: 'user.name',
      code: '<td>{user.name}</td>',
    },
    {
      repoKey: WEB,
      file: 'src/api/users.ts',
      line: 6,
      reads: 'CustomerResponse.name',
      code: 'name: string;',
    },
  ],
};

/** The canonical change: both repositories are green alone and broken together. */
export const rename: PullSpec = {
  number: 184,
  title: 'Rename name to fullName in user responses',
  body: 'Support asked for one field that always holds the full name. `UserResponse.name` becomes `fullName`, and the stored field is renamed with it so that the model and the response match.\n\nThe migration is reversible. Unit tests and types are updated.',
  author: 'kenji',
  branch: 'kwatabe/full-name',
  openedDaysAgo: 0.21,
  decisionMinutes: 4.2,
  files: [
    ['src/services/userService.ts', 'modified', 5, 5],
    ['src/models/User.ts', 'modified', 2, 2],
    ['migrations/20261212090000-rename-user-name.js', 'added', 17, 0],
    ['tests/userService.test.ts', 'modified', 8, 8],
  ],
  contractChanged: [
    ['GET /api/users/:id', 'name removed, fullName added'],
    ['GET /api/users', 'name removed, fullName added in each item'],
  ],
  schemaChanged: [['users', 'name renamed to fullName']],
  evidence: [
    contractCheck({
      repoKey: API,
      about: [n.getUser, n.listUsers, n.usersClient, n.customerPage, n.listPage, n.web],
      status: 'failed',
      severity: 'critical',
      title: 'customer-web still reads user.name',
      summary:
        'GET /api/users and GET /api/users/:id no longer return `name`. customer-web reads it in two pages, so customer names would render empty.',
      file: 'src/services/userService.ts',
      line: 15,
      durationMs: 620,
      contract: {
        ...userContract,
        after: USER_AFTER,
        removedFields: ['name'],
        addedFields: ['fullName'],
        possibleRenames: [{ from: 'name', to: 'fullName' }],
      },
    }),
    runnerCheck('tests', {
      repoKey: API,
      about: [n.userService, n.api],
      status: 'passed',
      title: '24 of 24 API tests passed',
      summary:
        'The mapper tests were updated in this pull request, so they agree with the new field name.',
      durationMs: 6_400,
      run: { command: 'npm test', exitCode: 0, total: 24, passed: 24, failed: 0, skipped: 0 },
    }),
    runnerCheck('typecheck', {
      repoKey: API,
      about: [n.userService, n.userModel, n.api],
      status: 'passed',
      title: 'The API compiles',
      summary: 'tsc found no errors. It only sees this repository, so it cannot see the web app.',
      durationMs: 9_100,
      run: { command: 'npm run typecheck', exitCode: 0 },
    }),
    migrationCheck({
      repoKey: API,
      about: [n.renameMigration, n.users, n.userModel, n.api],
      status: 'passed',
      title: 'users.name renames forwards and backwards',
      summary:
        'Up and down ran against 3 fixture documents. The documents after down match the originals.',
      durationMs: 2_300,
      migration: renameMigration,
    }),
    environmentCheck({
      repoKey: API,
      about: [n.api],
      status: 'passed',
      title: 'Every variable the API reads is defined',
      summary:
        'The change reads no new variables. MONGODB_URI and SESSION_SECRET exist in preview and production.',
      durationMs: 310,
      environment: {
        required: ['MONGODB_URI', 'SESSION_SECRET'],
        environments: {
          production: ['MONGODB_URI', 'SESSION_SECRET'],
          preview: ['MONGODB_URI', 'SESSION_SECRET'],
        },
        missing: [],
      },
    }),
    previewCheck({
      repoKey: API,
      about: [n.getUser, n.api],
      status: 'not_run',
      required: false,
      title: 'No preview for this commit',
      summary:
        'The preview deployment had not finished when the checks ran, so no route was requested.',
      preview: {
        deployment: null,
        routes: [{ path: '/api/users', expectStatus: 200, status: null, durationMs: null }],
      },
    }),
  ],
  fix: {
    title: 'Keep name as a deprecated alias',
    commitMessage: 'Return name next to fullName until customer-web has moved',
    description:
      'Adds `name: doc.fullName` back to the response mapper. The web app keeps working, and the old field can go once nothing reads it.',
    files: [
      ['src/services/userService.ts', 'modified', 3, 0],
      ['tests/userService.test.ts', 'modified', 6, 0],
    ],
    results: [
      contractCheck({
        repoKey: API,
        about: [n.getUser, n.listUsers, n.usersClient, n.customerPage, n.listPage, n.web],
        status: 'passed',
        title: 'customer-web gets every field it reads',
        summary:
          'The response has `fullName` and still has `name`, so all three reads in customer-web resolve.',
        file: 'src/services/userService.ts',
        line: 16,
        durationMs: 640,
        contract: { ...userContract, after: USER_ALIAS, addedFields: ['fullName'] },
      }),
      runnerCheck('tests', {
        repoKey: API,
        about: [n.userService, n.api],
        status: 'passed',
        title: '25 of 25 API tests passed',
        summary: 'A new test checks that name and fullName always hold the same value.',
        durationMs: 6_700,
        run: { command: 'npm test', exitCode: 0, total: 25, passed: 25, failed: 0, skipped: 0 },
      }),
      previewCheck({
        repoKey: API,
        about: [n.getUser, n.api],
        status: 'passed',
        required: false,
        title: 'Both user routes answer on the preview',
        summary: 'Each response contains `name` and `fullName`.',
        durationMs: 2_900,
        preview: {
          deployment: 'customer-api preview',
          routes: [
            { path: '/api/users', expectStatus: 200, status: 200, durationMs: 181 },
            {
              path: '/api/users/665f1c2a9d3e4b0012a1b001',
              expectStatus: 200,
              status: 200,
              durationMs: 94,
            },
          ],
        },
      }),
    ],
  },
};
