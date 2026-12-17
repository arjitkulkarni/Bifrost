import {
  contractCheck,
  environmentCheck,
  migrationCheck,
  previewCheck,
  runnerCheck,
  securityCheck,
} from './evidence';
import { CHECKOUT, CHECKOUT_WEB, LEDGER, PAY } from './checkout.graph';
import { minorUnits, orderContract } from './checkout.minorUnits';
import type { PullSpec } from './pull';

const n = CHECKOUT.ids;

const refundStatus: PullSpec = {
  number: 208,
  title: 'Show the refund state in the order summary',
  body: 'Uses `order.status`, which already carries `refunded` and `partially_refunded`.',
  author: 'nadia',
  branch: 'nhaddad/refund-state',
  openedDaysAgo: 2.3,
  decisionMinutes: 6.1,
  files: [
    ['src/components/OrderSummary.tsx', 'modified', 23, 4],
    ['src/components/OrderSummary.test.tsx', 'modified', 31, 2],
  ],
  evidence: [
    contractCheck({
      repoKey: CHECKOUT_WEB,
      about: [n.getOrder, n.orderSummary, n.checkout],
      status: 'passed',
      title: 'order.status is in the response',
      summary:
        'GET /v1/orders/:id returns status as a string. The component handles five known values and falls back to the raw text.',
      durationMs: 480,
      contract: {
        ...orderContract,
        consumers: [
          {
            repoKey: CHECKOUT_WEB,
            file: 'src/components/OrderSummary.tsx',
            line: 41,
            reads: 'order.status',
          },
        ],
      },
    }),
    runnerCheck('tests', {
      repoKey: CHECKOUT_WEB,
      about: [n.orderSummary, n.checkout],
      status: 'passed',
      title: '87 of 87 web tests passed',
      summary: 'One new case per refund state.',
      durationMs: 14_200,
      run: { command: 'npm test', exitCode: 0, total: 87, passed: 87, failed: 0, skipped: 0 },
    }),
    runnerCheck('build', {
      repoKey: CHECKOUT_WEB,
      about: [n.checkout],
      status: 'passed',
      title: 'The checkout builds',
      summary: 'The bundle grew by 0.4 KB.',
      durationMs: 19_900,
      run: { command: 'npm run build', exitCode: 0 },
    }),
    previewCheck({
      repoKey: CHECKOUT_WEB,
      about: [n.checkoutPage, n.checkout],
      status: 'passed',
      title: 'The checkout loads on the preview',
      summary: 'Two routes answered 200.',
      durationMs: 3_400,
      preview: {
        deployment: 'checkout-web preview',
        routes: [
          { path: '/checkout', expectStatus: 200, status: 200, durationMs: 240 },
          { path: '/orders/ord_1042', expectStatus: 200, status: 200, durationMs: 205 },
        ],
      },
    }),
  ],
  previousHead: {
    hoursAfterOpen: 20,
    message: 'Handle partially_refunded',
    results: { tests: 'warning' },
  },
  approvals: [
    {
      by: 'tobias',
      action: 'approve',
      comment: 'Copy matches what support uses.',
      hoursAfterOpen: 4,
      onPreviousHead: true,
    },
  ],
};

const idempotentLedger: PullSpec = {
  number: 58,
  title: 'Retry failed ledger posts with an idempotency key',
  body: 'A post that times out is retried up to five times. The key is the order id plus the entry type, so a retry cannot book twice.',
  author: 'kenji',
  branch: 'kwatabe/ledger-retries',
  openedDaysAgo: 3.2,
  decisionMinutes: 9.5,
  files: [
    ['src/ledger/postEntry.ts', 'modified', 48, 11],
    ['src/consumers/orderPaid.ts', 'modified', 7, 3],
    ['tests/postEntry.test.ts', 'modified', 64, 0],
  ],
  limitations: ['The queue that calls orderPaid is not visible to static analysis.'],
  evidence: [
    runnerCheck('tests', {
      repoKey: LEDGER,
      about: [n.postEntry, n.ledger],
      status: 'passed',
      title: '41 of 41 worker tests passed',
      summary: 'The retry loop is tested with a fake clock and a fake collection.',
      durationMs: 5_900,
      run: { command: 'npm test', exitCode: 0, total: 41, passed: 41, failed: 0, skipped: 0 },
    }),
    runnerCheck('typecheck', {
      repoKey: LEDGER,
      about: [n.ledger],
      status: 'passed',
      title: 'The worker compiles',
      summary: 'tsc found no errors.',
      durationMs: 6_600,
      run: { command: 'npm run typecheck', exitCode: 0 },
    }),
    runnerCheck('integration', {
      repoKey: LEDGER,
      about: [n.postEntry, n.entries, n.ledger],
      status: 'not_run',
      title: 'The double-booking test did not run',
      summary:
        'It needs a MongoDB replica set and ledger-worker has no runner with one. Until it runs, nobody knows whether a retry can book twice.',
      run: { command: 'npm run test:integration', exitCode: null },
    }),
    environmentCheck({
      repoKey: LEDGER,
      about: [n.ledger],
      status: 'passed',
      title: 'No new variables',
      summary: 'The worker reads the same two variables as before.',
      durationMs: 260,
      environment: {
        required: ['MONGODB_URI', 'PAYMENTS_API_URL'],
        environments: { production: ['MONGODB_URI', 'PAYMENTS_API_URL'] },
        missing: [],
      },
    }),
  ],
  fix: {
    title: 'Start a replica set in the test job',
    commitMessage: 'Run integration tests against a single-node replica set',
    description:
      'Adds a one-node replica set to the test job, which is enough for transactions and the unique key.',
    files: [['.github/workflows/test.yml', 'modified', 18, 2]],
    results: [
      runnerCheck('integration', {
        repoKey: LEDGER,
        about: [n.postEntry, n.entries, n.ledger],
        status: 'passed',
        title: '500 retried posts booked once each',
        summary:
          'The test kills the connection in the middle of a post and replays the message. No entry was written twice.',
        durationMs: 37_000,
        run: {
          command: 'npm run test:integration',
          exitCode: 0,
          total: 9,
          passed: 9,
          failed: 0,
          skipped: 0,
        },
      }),
    ],
  },
};

const refundsEndpoint: PullSpec = {
  number: 309,
  title: 'Add POST /v1/refunds',
  body: 'Full and partial refunds for support. Nothing calls it yet.',
  author: 'jonas',
  branch: 'jfeldt/refunds',
  openedDaysAgo: 11.6,
  decisionMinutes: 8.2,
  files: [
    ['src/routes/refunds.ts', 'added', 57, 0],
    ['src/services/chargeService.ts', 'modified', 44, 6],
    ['tests/charges.test.ts', 'modified', 71, 0],
  ],
  contractChanged: [['POST /v1/refunds', 'new endpoint']],
  evidence: [
    contractCheck({
      repoKey: PAY,
      about: [n.postPayment, n.paymentsClient, n.checkout],
      status: 'passed',
      title: 'Existing responses are unchanged',
      summary:
        'POST /v1/payments still returns every field checkout-web reads. POST /v1/refunds has no consumer yet.',
      durationMs: 610,
      contract: {
        endpoint: 'POST /v1/refunds',
        producer: { repoKey: PAY, file: 'src/routes/refunds.ts', line: 14 },
        before: 'does not exist',
        after: '{ id: string; orderId: string; amount: number; status: string }',
        addedFields: ['id', 'orderId', 'amount', 'status'],
      },
    }),
    runnerCheck('tests', {
      repoKey: PAY,
      about: [n.chargeService, n.payments],
      status: 'passed',
      title: '118 of 118 API tests passed',
      summary: 'Nine new cases for full, partial and refused refunds.',
      durationMs: 20_800,
      run: { command: 'npm test', exitCode: 0, total: 118, passed: 118, failed: 0, skipped: 0 },
    }),
    runnerCheck('integration', {
      repoKey: PAY,
      about: [n.postRefund, n.payments],
      status: 'warning',
      severity: 'medium',
      title: 'One refund test passed on the second try',
      summary:
        'The provider sandbox timed out once. The retry passed, so the result is usable but not clean.',
      durationMs: 52_000,
      run: {
        command: 'npm run test:integration',
        exitCode: 0,
        total: 14,
        passed: 14,
        failed: 0,
        skipped: 0,
      },
    }),
    securityCheck({
      repoKey: PAY,
      about: [n.refundsRoute, n.payments],
      status: 'passed',
      title: 'The new route requires a signed-in support role',
      summary: 'The rules found authentication and a role check on POST /v1/refunds.',
      durationMs: 1_700,
      security: { scannedFiles: 3, findings: [] },
    }),
  ],
  approvals: [
    {
      by: 'mara',
      action: 'approve',
      comment: 'The flaky sandbox call is known. Fine to merge.',
      hoursAfterOpen: 22,
    },
  ],
  finished: { state: 'merged', hoursAfterOpen: 25, by: 'jonas' },
  release: {
    outcome: 'degraded',
    note: 'Refund requests were slow for two hours while the provider sandbox key was still active.',
  },
};

const dropCustomerName: PullSpec = {
  number: 306,
  title: 'Drop customerName from orders',
  body: 'The name lives in customer-api. Removes the copy from the order document and from the response.',
  author: 'kenji',
  branch: 'kwatabe/drop-customer-name',
  openedDaysAgo: 25.2,
  decisionMinutes: 7.7,
  files: [
    ['src/models/Order.ts', 'modified', 0, 3],
    ['src/services/orderService.ts', 'modified', 2, 8],
    ['migrations/20261119083000-drop-customer-name.js', 'added', 12, 0],
  ],
  contractChanged: [['GET /v1/orders/:id', 'customerName removed']],
  schemaChanged: [['orders', 'customerName dropped']],
  evidence: [
    contractCheck({
      repoKey: PAY,
      about: [n.getOrder, n.orderPaid, n.ledger],
      status: 'failed',
      severity: 'high',
      title: 'ledger-worker reads order.customerName',
      summary:
        'The worker puts the customer name on the ledger entry. Without it the entry fails validation.',
      durationMs: 560,
      contract: {
        ...orderContract,
        before:
          '{ id: string; amount: number; currency: string; status: string; customerName: string }',
        removedFields: ['customerName'],
        consumers: [
          {
            repoKey: LEDGER,
            file: 'src/consumers/orderPaid.ts',
            line: 34,
            reads: 'order.customerName',
            code: 'memo: order.customerName,',
          },
        ],
      },
    }),
    migrationCheck({
      repoKey: PAY,
      about: [n.dropNameMigration, n.orders, n.orderModel, n.ordersDb],
      status: 'passed',
      title: 'The field is removed from every order',
      summary: 'Up ran on 1,000 orders. There is no down, so the names cannot be restored.',
      durationMs: 7_900,
      migration: {
        file: 'migrations/20261119083000-drop-customer-name.js',
        operations: [
          {
            kind: 'dropField',
            collection: 'orders',
            field: 'customerName',
            destructive: true,
            line: 6,
          },
        ],
        hasDown: false,
        destructive: true,
        up: { status: 'passed', documents: 1_000, durationMs: 5_100 },
        down: null,
      },
    }),
    runnerCheck('tests', {
      repoKey: PAY,
      about: [n.orderService, n.payments],
      status: 'passed',
      title: '109 of 109 API tests passed',
      summary: 'The API tests do not know about the worker.',
      durationMs: 20_100,
      run: { command: 'npm test', exitCode: 0, total: 109, passed: 109, failed: 0, skipped: 0 },
    }),
    previewCheck({
      repoKey: PAY,
      about: [n.getOrder, n.payments],
      status: 'not_run',
      required: false,
      title: 'No preview for this commit',
      summary: 'The pull request was merged before the preview was ready.',
      preview: {
        deployment: null,
        routes: [
          { path: '/v1/orders/ord_1042', expectStatus: 200, status: null, durationMs: null },
        ],
      },
    }),
  ],
  approvals: [
    {
      by: 'mara',
      action: 'override_approve',
      comment: 'The worker change is ready and ships right after this.',
      hoursAfterOpen: 2.4,
    },
  ],
  finished: { state: 'merged', hoursAfterOpen: 2.9, by: 'mara' },
  release: {
    outcome: 'rolled_back',
    note: 'The worker release was delayed. 212 ledger entries failed validation before the API was rolled back.',
    recordedHoursAfterMerge: 4,
  },
};

export const CHECKOUT_PULLS = {
  [PAY]: [minorUnits, refundsEndpoint, dropCustomerName],
  [CHECKOUT_WEB]: [refundStatus],
  [LEDGER]: [idempotentLedger],
};
