import { contractCheck, migrationCheck, previewCheck, runnerCheck } from './evidence';
import { CHECKOUT, CHECKOUT_WEB, LEDGER, PAY } from './checkout.graph';
import type { PullSpec } from './pull';

const n = CHECKOUT.ids;
const ORDER = '{ id: string; amount: number; currency: string; status: string }';

export const orderContract = {
  endpoint: 'GET /v1/orders/:id',
  producer: { repoKey: PAY, file: 'src/services/orderService.ts', line: 19 },
  before: ORDER,
  after: ORDER,
  consumers: [
    {
      repoKey: CHECKOUT_WEB,
      file: 'src/components/OrderSummary.tsx',
      line: 28,
      reads: 'order.amount',
      code: 'formatPrice(order.amount, order.currency)',
    },
    {
      repoKey: LEDGER,
      file: 'src/consumers/orderPaid.ts',
      line: 31,
      reads: 'order.amount',
      code: 'credit: order.amount,',
    },
  ],
};

export const minorUnits: PullSpec = {
  number: 312,
  title: 'Store order amounts in minor units',
  body: 'Floating point totals drift by a cent on long orders. Amounts are stored as integers (cents) and the migration converts existing orders.\n\n`GET /v1/orders/:id` returns `amountMinor` in place of `amount`.',
  author: 'jonas',
  branch: 'jfeldt/minor-units',
  openedDaysAgo: 0.9,
  decisionMinutes: 7.4,
  files: [
    ['src/models/Order.ts', 'modified', 6, 4],
    ['src/services/orderService.ts', 'modified', 22, 17],
    ['migrations/20261208101500-order-minor-units.js', 'added', 38, 0],
    ['tests/orders.test.ts', 'modified', 19, 12],
  ],
  contractChanged: [['GET /v1/orders/:id', 'amount removed, amountMinor added']],
  schemaChanged: [['orders', 'amount (double) becomes amountMinor (int)']],
  evidence: [
    contractCheck({
      repoKey: PAY,
      about: [n.getOrder, n.ordersClient, n.orderSummary, n.checkout],
      status: 'failed',
      severity: 'critical',
      title: 'checkout-web reads order.amount, which is gone',
      summary:
        'The order total on the checkout page would show as NaN. `amountMinor` is new and nothing reads it yet.',
      file: 'src/services/orderService.ts',
      line: 19,
      durationMs: 690,
      contract: {
        ...orderContract,
        after: '{ id: string; amountMinor: number; currency: string; status: string }',
        removedFields: ['amount'],
        addedFields: ['amountMinor'],
        possibleRenames: [{ from: 'amount', to: 'amountMinor' }],
        consumers: [orderContract.consumers[0]!],
      },
    }),
    contractCheck({
      repoKey: PAY,
      about: [n.getOrder, n.orderPaid, n.ledger],
      status: 'failed',
      severity: 'critical',
      title: 'ledger-worker would post undefined amounts',
      summary: 'orderPaid.ts copies order.amount into the credit line of a ledger entry.',
      file: 'src/services/orderService.ts',
      line: 19,
      durationMs: 410,
      contract: {
        ...orderContract,
        after: '{ id: string; amountMinor: number; currency: string; status: string }',
        removedFields: ['amount'],
        addedFields: ['amountMinor'],
        possibleRenames: [{ from: 'amount', to: 'amountMinor' }],
        consumers: [orderContract.consumers[1]!],
      },
    }),
    migrationCheck({
      repoKey: PAY,
      about: [n.minorUnitsMigration, n.orders, n.orderModel, n.ordersDb],
      status: 'failed',
      severity: 'critical',
      title: 'Rolling back changes 3 of 1,000 orders',
      summary:
        '`down` divides by 100 for every currency. Orders in JPY have no minor unit, so they come back 100 times too small.',
      durationMs: 14_700,
      migration: {
        file: 'migrations/20261208101500-order-minor-units.js',
        operations: [
          {
            kind: 'changeType',
            collection: 'orders',
            field: 'amount',
            to: 'amountMinor: int',
            destructive: true,
            line: 12,
          },
        ],
        hasDown: true,
        destructive: true,
        up: { status: 'passed', documents: 1_000, durationMs: 6_200 },
        down: { status: 'failed', documents: 1_000, durationMs: 5_900, mismatches: 3 },
      },
    }),
    runnerCheck('tests', {
      repoKey: PAY,
      about: [n.orderService, n.payments],
      status: 'failed',
      severity: 'high',
      title: '2 of 118 API tests failed',
      summary: 'Refund tests still expect amounts with decimals.',
      file: 'tests/charges.test.ts',
      line: 74,
      durationMs: 21_500,
      run: {
        command: 'npm test',
        exitCode: 1,
        total: 118,
        passed: 116,
        failed: 2,
        skipped: 0,
        failures: [
          {
            file: 'tests/charges.test.ts',
            line: 74,
            name: 'refunds part of a payment',
            message: 'expected 1250, received 12.5',
          },
          {
            file: 'tests/charges.test.ts',
            line: 91,
            name: 'refuses a refund above the paid amount',
            message: 'expected ChargeError, received undefined',
          },
        ],
      },
    }),
    runnerCheck('typecheck', {
      repoKey: PAY,
      about: [n.payments],
      status: 'passed',
      title: 'The API compiles',
      summary: 'Both fields are numbers, so the compiler cannot see the change of unit.',
      durationMs: 11_300,
      run: { command: 'npm run typecheck', exitCode: 0 },
    }),
    previewCheck({
      repoKey: PAY,
      about: [n.getOrder, n.payments],
      status: 'failed',
      severity: 'high',
      required: false,
      title: 'The order route answers 500 on the preview',
      summary:
        'The preview database was not migrated, so the new code reads a field that does not exist.',
      durationMs: 2_200,
      preview: {
        deployment: 'payments-api preview',
        routes: [
          { path: '/v1/orders/ord_1042', expectStatus: 200, status: 500, durationMs: 143 },
          { path: '/healthz', expectStatus: 200, status: 200, durationMs: 22 },
        ],
      },
    }),
  ],
  fix: {
    title: 'Add amountMinor without removing amount',
    commitMessage: 'Write both amount fields and skip currencies without minor units',
    description:
      'Keeps `amount` in the response and in the document, adds `amountMinor` next to it and leaves JPY orders untouched. Removing `amount` becomes a later change, once both readers have moved.',
    files: [
      ['src/services/orderService.ts', 'modified', 9, 6],
      ['migrations/20261208101500-order-minor-units.js', 'modified', 11, 7],
      ['tests/charges.test.ts', 'modified', 14, 14],
    ],
    results: [
      contractCheck({
        repoKey: PAY,
        about: [n.getOrder, n.ordersClient, n.orderSummary, n.checkout],
        status: 'passed',
        title: 'checkout-web gets every field it reads',
        summary: 'order.amount is back in the response, with the same unit as before.',
        durationMs: 700,
        contract: {
          ...orderContract,
          after:
            '{ id: string; amount: number; amountMinor: number; currency: string; status: string }',
          addedFields: ['amountMinor'],
          consumers: [orderContract.consumers[0]!],
        },
      }),
      contractCheck({
        repoKey: PAY,
        about: [n.getOrder, n.orderPaid, n.ledger],
        status: 'passed',
        title: 'ledger-worker gets every field it reads',
        summary: 'orderPaid.ts still finds order.amount.',
        durationMs: 420,
        contract: {
          ...orderContract,
          after:
            '{ id: string; amount: number; amountMinor: number; currency: string; status: string }',
          addedFields: ['amountMinor'],
          consumers: [orderContract.consumers[1]!],
        },
      }),
      migrationCheck({
        repoKey: PAY,
        about: [n.minorUnitsMigration, n.orders, n.orderModel, n.ordersDb],
        status: 'passed',
        title: 'The migration is reversible for all 1,000 orders',
        summary:
          'Up adds a field and down removes it. Every document matches its original after down.',
        durationMs: 13_100,
        migration: {
          file: 'migrations/20261208101500-order-minor-units.js',
          operations: [
            {
              kind: 'addField',
              collection: 'orders',
              field: 'amountMinor',
              destructive: false,
              line: 12,
            },
          ],
          hasDown: true,
          destructive: false,
          up: { status: 'passed', documents: 1_000, durationMs: 5_800 },
          down: { status: 'passed', documents: 1_000, durationMs: 5_500, mismatches: 0 },
        },
      }),
      runnerCheck('tests', {
        repoKey: PAY,
        about: [n.orderService, n.payments],
        status: 'passed',
        title: '121 of 121 API tests passed',
        summary: 'Three new cases cover JPY, EUR and an order with mixed lines.',
        durationMs: 22_100,
        run: { command: 'npm test', exitCode: 0, total: 121, passed: 121, failed: 0, skipped: 0 },
      }),
      previewCheck({
        repoKey: PAY,
        about: [n.getOrder, n.payments],
        status: 'warning',
        severity: 'low',
        required: false,
        title: 'The order route answers, but slowly',
        summary:
          'GET /v1/orders/ord_1042 took 1.9 s on a cold start. The limit for a warning is 1.5 s.',
        durationMs: 4_000,
        preview: {
          deployment: 'payments-api preview',
          routes: [
            { path: '/v1/orders/ord_1042', expectStatus: 200, status: 200, durationMs: 1_904 },
          ],
        },
      }),
    ],
  },
  approvals: [
    {
      by: 'ines',
      action: 'request_changes',
      comment:
        'Finance needs JPY to survive a rollback. Please keep amount until the ledger has moved.',
      hoursAfterOpen: 6,
    },
  ],
};
