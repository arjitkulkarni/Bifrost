import {
  contractCheck,
  environmentCheck,
  previewCheck,
  runnerCheck,
  securityCheck,
} from './evidence';
import { API, CUSTOMER, WEB } from './customer.graph';
import { USER_RESPONSE, rename, userContract } from './customer.rename';
import type { PullSpec } from './pull';

const n = CUSTOMER.ids;

const planBadge: PullSpec = {
  number: 97,
  title: 'Show the plan on the customer page',
  body: 'Adds a small plan label next to the customer name. `plan` has been in the response since the first version, so the API does not change.',
  author: 'nadia',
  branch: 'nhaddad/plan-label',
  openedDaysAgo: 1.1,
  decisionMinutes: 5.5,
  files: [
    ['src/pages/CustomerPage.tsx', 'modified', 14, 2],
    ['src/api/users.ts', 'modified', 1, 0],
    ['src/api/users.test.ts', 'modified', 9, 1],
  ],
  evidence: [
    contractCheck({
      repoKey: WEB,
      about: [n.getUser, n.usersClient, n.customerPage, n.web],
      status: 'passed',
      title: 'The API already returns plan',
      summary:
        "customer-web now reads `user.plan`. GET /api/users/:id returns it as 'free' | 'pro', which matches.",
      durationMs: 540,
      contract: {
        endpoint: 'GET /api/users/:id',
        producer: { repoKey: API, file: 'src/services/userService.ts', line: 17 },
        before: USER_RESPONSE,
        after: USER_RESPONSE,
        consumers: [
          {
            repoKey: WEB,
            file: 'src/pages/CustomerPage.tsx',
            line: 33,
            reads: 'user.plan',
            code: '<PlanLabel plan={user.plan} />',
          },
        ],
      },
    }),
    runnerCheck('tests', {
      repoKey: WEB,
      about: [n.usersClient, n.web],
      status: 'passed',
      title: '61 of 61 web tests passed',
      summary: 'Includes a new case for a customer on the pro plan.',
      durationMs: 11_800,
      run: { command: 'npm test', exitCode: 0, total: 61, passed: 61, failed: 0, skipped: 0 },
    }),
    runnerCheck('build', {
      repoKey: WEB,
      about: [n.web],
      status: 'passed',
      title: 'The web app builds',
      summary: 'Type check and production build finished without errors.',
      durationMs: 18_200,
      run: { command: 'npm run build', exitCode: 0 },
    }),
    previewCheck({
      repoKey: WEB,
      about: [n.customerPage, n.web],
      status: 'passed',
      title: 'Customer pages load on the preview',
      summary: 'Two routes answered 200.',
      durationMs: 3_100,
      preview: {
        deployment: 'customer-web preview',
        routes: [
          { path: '/customers', expectStatus: 200, status: 200, durationMs: 212 },
          {
            path: '/customers/665f1c2a9d3e4b0012a1b001',
            expectStatus: 200,
            status: 200,
            durationMs: 188,
          },
        ],
      },
    }),
  ],
  approvals: [
    {
      by: 'tobias',
      action: 'approve',
      comment: 'Checked a free and a pro customer on the preview.',
      hoursAfterOpen: 3.5,
    },
  ],
};

const rotateSecret: PullSpec = {
  number: 186,
  title: 'Accept the previous session secret during rotation',
  body: 'Sessions signed with `SESSION_SECRET_PREVIOUS` stay valid while the secret rotates. New sessions always use `SESSION_SECRET`.',
  author: 'jonas',
  branch: 'jfeldt/secret-rotation',
  openedDaysAgo: 1.9,
  decisionMinutes: 6.8,
  files: [
    ['src/services/sessionService.ts', 'modified', 31, 9],
    ['tests/sessions.test.ts', 'modified', 42, 3],
  ],
  envAdded: ['SESSION_SECRET_PREVIOUS'],
  evidence: [
    contractCheck({
      repoKey: API,
      about: [n.createSession, n.sessionsRoute, n.signInPage, n.sessionsPage, n.web, n.admin],
      status: 'passed',
      title: 'Session responses are unchanged',
      summary:
        'POST /api/sessions and GET /api/sessions return the same fields as before. customer-web reads expiresAt and userId.',
      durationMs: 580,
      contract: {
        endpoint: 'POST /api/sessions',
        producer: { repoKey: API, file: 'src/routes/sessions.ts', line: 11 },
        before: '{ userId: string; expiresAt: string }',
        after: '{ userId: string; expiresAt: string }',
        consumers: [
          { repoKey: WEB, file: 'src/pages/SignInPage.tsx', line: 22, reads: 'session.expiresAt' },
        ],
      },
    }),
    runnerCheck('tests', {
      repoKey: API,
      about: [n.sessionService, n.sessionsRoute, n.api],
      status: 'passed',
      title: '29 of 29 API tests passed',
      summary:
        'Five new cases cover tokens signed with the old secret, the new secret and neither.',
      durationMs: 7_200,
      run: { command: 'npm test', exitCode: 0, total: 29, passed: 29, failed: 0, skipped: 0 },
    }),
    runnerCheck('typecheck', {
      repoKey: API,
      about: [n.api],
      status: 'passed',
      title: 'The API compiles',
      summary: 'tsc found no errors.',
      durationMs: 8_900,
      run: { command: 'npm run typecheck', exitCode: 0 },
    }),
    environmentCheck({
      repoKey: API,
      about: [n.sessionService, n.api],
      status: 'warning',
      severity: 'medium',
      title: 'SESSION_SECRET_PREVIOUS is not set in preview',
      summary:
        'Production defines the variable and preview does not. The code treats it as optional, so previews run without rotation.',
      file: 'src/services/sessionService.ts',
      line: 9,
      durationMs: 290,
      environment: {
        required: ['SESSION_SECRET', 'SESSION_SECRET_PREVIOUS'],
        environments: {
          production: ['MONGODB_URI', 'SESSION_SECRET', 'SESSION_SECRET_PREVIOUS'],
          preview: ['MONGODB_URI', 'SESSION_SECRET'],
        },
        missing: [{ environment: 'preview', key: 'SESSION_SECRET_PREVIOUS' }],
      },
    }),
    securityCheck({
      repoKey: API,
      about: [n.sessionService, n.api],
      status: 'passed',
      title: 'No secret is logged or returned',
      summary: 'The rules looked at both changed files and found nothing.',
      durationMs: 1_300,
      security: { scannedFiles: 2, findings: [] },
    }),
  ],
  fix: {
    title: 'Declare the variable as optional',
    commitMessage: 'List SESSION_SECRET_PREVIOUS as optional in bifrost.config.json',
    description:
      'Moves the variable to env.optional, which states on purpose that previews run without it.',
    files: [['bifrost.config.json', 'modified', 1, 0]],
    results: [
      environmentCheck({
        repoKey: API,
        about: [n.sessionService, n.api],
        status: 'passed',
        title: 'Every required variable is defined',
        summary:
          'SESSION_SECRET_PREVIOUS is declared optional. All required variables exist in preview and production.',
        durationMs: 300,
        environment: {
          required: ['SESSION_SECRET'],
          environments: {
            production: ['MONGODB_URI', 'SESSION_SECRET', 'SESSION_SECRET_PREVIOUS'],
            preview: ['MONGODB_URI', 'SESSION_SECRET'],
          },
          missing: [],
        },
      }),
    ],
  },
};

const cookieClient: PullSpec = {
  number: 99,
  title: 'Send the session cookie from the shared API client',
  body: 'All requests go through `src/api/client.ts` with `credentials: include`. Removes the token that pages kept in memory.',
  author: 'nadia',
  branch: 'nhaddad/cookie-client',
  openedDaysAgo: 0.6,
  decisionMinutes: 16,
  files: [
    ['src/api/client.ts', 'modified', 27, 41],
    ['src/pages/SignInPage.tsx', 'modified', 6, 19],
    ['src/api/users.test.ts', 'modified', 12, 4],
  ],
  evidence: [
    contractCheck({
      repoKey: WEB,
      about: [n.createSession, n.signInPage, n.usersClient, n.web],
      status: 'passed',
      title: 'Sign-in reads fields the API returns',
      summary: 'SignInPage reads session.expiresAt. POST /api/sessions returns it.',
      durationMs: 510,
      contract: {
        endpoint: 'POST /api/sessions',
        producer: { repoKey: API, file: 'src/routes/sessions.ts', line: 11 },
        before: '{ userId: string; expiresAt: string }',
        after: '{ userId: string; expiresAt: string }',
        consumers: [
          { repoKey: WEB, file: 'src/pages/SignInPage.tsx', line: 18, reads: 'session.expiresAt' },
        ],
      },
    }),
    runnerCheck('tests', {
      repoKey: WEB,
      about: [n.usersClient, n.web],
      status: 'passed',
      title: '63 of 63 web tests passed',
      summary: 'The tests mock fetch, so they do not prove that the cookie reaches the API.',
      durationMs: 12_300,
      run: { command: 'npm test', exitCode: 0, total: 63, passed: 63, failed: 0, skipped: 0 },
    }),
    runnerCheck('build', {
      repoKey: WEB,
      about: [n.web],
      status: 'passed',
      title: 'The web app builds',
      summary: 'Type check and production build finished without errors.',
      durationMs: 17_600,
      run: { command: 'npm run build', exitCode: 0 },
    }),
    runnerCheck('integration', {
      repoKey: WEB,
      about: [n.createSession, n.signInPage, n.web],
      status: 'unknown',
      title: 'The sign-in flow has no result',
      summary:
        'The runner stopped answering after 10 minutes and left no results file. Nothing is known about signing in with the cookie.',
      run: {
        command: 'npm run test:integration',
        exitCode: null,
        logExcerpt:
          'starting customer-api on :4100\nwaiting for http://localhost:4100/api/health\ntimed out after 600 s',
      },
    }),
    previewCheck({
      repoKey: WEB,
      about: [n.signInPage, n.web],
      status: 'skipped',
      required: false,
      title: 'Preview checks skipped',
      summary: 'The preview runs on another domain, where the session cookie is not sent.',
      preview: {
        deployment: 'customer-web preview',
        routes: [{ path: '/sign-in', expectStatus: 200, status: null, durationMs: null }],
      },
    }),
  ],
  fix: {
    title: 'Wait for the database before the API starts',
    commitMessage: 'Start customer-api after MongoDB reports healthy in integration tests',
    description:
      'The API never came up because the database container was still starting. The test setup now waits for it.',
    files: [['tests/integration/compose.yml', 'modified', 7, 1]],
    results: [
      runnerCheck('integration', {
        repoKey: WEB,
        about: [n.createSession, n.signInPage, n.web],
        status: 'passed',
        title: 'Signing in with the cookie works end to end',
        summary: '7 of 7 flows passed against a running customer-api.',
        durationMs: 48_000,
        run: {
          command: 'npm run test:integration',
          exitCode: 0,
          total: 7,
          passed: 7,
          failed: 0,
          skipped: 0,
        },
      }),
    ],
  },
};

const lastSeen: PullSpec = {
  number: 181,
  title: 'Add lastSeenAt to user responses',
  body: 'Support wants to see when a customer was last active. The field is optional and additive.',
  author: 'kenji',
  branch: 'kwatabe/last-seen',
  openedDaysAgo: 8.4,
  decisionMinutes: 4.9,
  files: [
    ['src/services/userService.ts', 'modified', 4, 0],
    ['src/models/User.ts', 'modified', 2, 0],
    ['tests/userService.test.ts', 'modified', 11, 0],
  ],
  contractChanged: [['GET /api/users/:id', 'lastSeenAt added as optional']],
  evidence: [
    contractCheck({
      repoKey: API,
      about: [n.getUser, n.listUsers, n.usersClient, n.web],
      status: 'passed',
      title: 'The new field is additive',
      summary:
        'Nothing was removed or changed type. Every field customer-web reads is still there.',
      durationMs: 600,
      contract: {
        ...userContract,
        after:
          "{ id: string; name: string; email: string; plan: 'free' | 'pro'; lastSeenAt?: string }",
        addedFields: ['lastSeenAt'],
      },
    }),
    runnerCheck('tests', {
      repoKey: API,
      about: [n.userService, n.api],
      status: 'passed',
      title: '24 of 24 API tests passed',
      summary: 'Two new cases cover customers with and without activity.',
      durationMs: 6_100,
      run: { command: 'npm test', exitCode: 0, total: 24, passed: 24, failed: 0, skipped: 0 },
    }),
    runnerCheck('typecheck', {
      repoKey: API,
      about: [n.api],
      status: 'passed',
      title: 'The API compiles',
      summary: 'tsc found no errors.',
      durationMs: 8_800,
      run: { command: 'npm run typecheck', exitCode: 0 },
    }),
  ],
  approvals: [{ by: 'ines', action: 'approve', hoursAfterOpen: 5 }],
  finished: { state: 'merged', hoursAfterOpen: 7, by: 'kenji' },
  release: { outcome: 'healthy', note: 'No change in error rate after a day.' },
};

export const CUSTOMER_PULLS = {
  [API]: [rename, rotateSecret, lastSeen],
  [WEB]: [planBadge, cookieClient],
};
