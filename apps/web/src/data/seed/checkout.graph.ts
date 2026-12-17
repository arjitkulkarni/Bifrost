import { graphBuilder } from './graphBuilder';

/** Checkout and payments: the payments API, the checkout page and the worker that writes the ledger. */

export const PAY = 'acme/payments-api';
export const CHECKOUT_WEB = 'acme/checkout-web';
export const LEDGER = 'acme/ledger-worker';

const g = graphBuilder();
g.repository(PAY);
g.repository(CHECKOUT_WEB);
g.repository(LEDGER);

const payments = g.component(PAY, 'payments', 'Payments API', 'backend', 'critical', ['src/**']);
const ordersDb = g.component(PAY, 'orders-db', 'Orders database', 'database', 'critical', [
  'migrations/**',
  'src/models/**',
]);
const checkout = g.component(CHECKOUT_WEB, 'checkout', 'Checkout page', 'frontend', 'high', [
  'src/**',
]);
const ledger = g.component(LEDGER, 'ledger', 'Ledger worker', 'service', 'high', ['src/**']);

const ordersRoute = g.module(payments, 'src/routes/orders.ts');
const paymentsRoute = g.module(payments, 'src/routes/payments.ts');
const refundsRoute = g.module(payments, 'src/routes/refunds.ts');
const orderService = g.module(payments, 'src/services/orderService.ts');
const chargeService = g.module(payments, 'src/services/chargeService.ts');
const orderModel = g.module(ordersDb, 'src/models/Order.ts');
const orders = g.collection(ordersDb, 'orders');
const paymentsCollection = g.collection(ordersDb, 'payments');
const minorUnitsMigration = g.migration(
  ordersDb,
  'migrations/20261208101500-order-minor-units.js',
  orders,
);
const dropNameMigration = g.migration(
  ordersDb,
  'migrations/20261119083000-drop-customer-name.js',
  orders,
);
g.link(ordersRoute, 'imports', orderService, { line: 4 });
g.link(paymentsRoute, 'imports', chargeService, { line: 6 });
g.link(refundsRoute, 'imports', chargeService, { line: 5 });
g.link(chargeService, 'imports', orderService, { line: 7 });
g.link(orderService, 'imports', orderModel, { line: 3 });
g.link(orderModel, 'reads', orders, { line: 41, extractor: 'mongoose-models' });
g.link(chargeService, 'writes', paymentsCollection, { line: 58 });

const getOrder = g.endpoint(payments, 'GET', '/v1/orders/:id', [[ordersRoute, 12]]);
const postPayment = g.endpoint(payments, 'POST', '/v1/payments', [[paymentsRoute, 18]]);
const postRefund = g.endpoint(payments, 'POST', '/v1/refunds', [[refundsRoute, 14]]);
g.envVar(payments, 'PAYMENT_PROVIDER_KEY', [[chargeService, 11]]);
g.envVar(payments, 'WEBHOOK_SIGNING_SECRET', [[paymentsRoute, 9]]);
g.testSuite(payments, 'tests/orders.test.ts', [orderService, ordersRoute]);
g.testSuite(payments, 'tests/charges.test.ts', [chargeService]);
g.environment(PAY, 'production', [payments]);

const ordersClient = g.module(checkout, 'src/api/orders.ts');
const paymentsClient = g.module(checkout, 'src/api/payments.ts');
const checkoutPage = g.module(checkout, 'src/pages/CheckoutPage.tsx');
const orderSummary = g.module(checkout, 'src/components/OrderSummary.tsx');
g.link(checkoutPage, 'imports', orderSummary, { line: 5 });
g.link(checkoutPage, 'imports', paymentsClient, { line: 6 });
g.link(orderSummary, 'imports', ordersClient, { line: 2 });
g.link(ordersClient, 'consumes', getOrder, { line: 14 });
g.link(paymentsClient, 'consumes', postPayment, { line: 21 });
g.testSuite(checkout, 'src/components/OrderSummary.test.tsx', [orderSummary]);

const postEntry = g.module(ledger, 'src/ledger/postEntry.ts');
const orderPaid = g.module(ledger, 'src/consumers/orderPaid.ts');
const entries = g.collection(ledger, 'ledger_entries');
g.link(orderPaid, 'imports', postEntry, { line: 4 });
g.link(orderPaid, 'consumes', getOrder, { line: 27 });
g.link(postEntry, 'writes', entries, { line: 33 });
g.testSuite(ledger, 'tests/postEntry.test.ts', [postEntry]);

export const CHECKOUT = {
  key: 'checkout',
  name: 'Checkout and payments',
  slug: 'checkout-and-payments',
  description:
    'Orders, card payments and the ledger. A change to an order reaches three repositories.',
  createdDaysAgo: 188,
  limitations: [
    'Queue messages between payments-api and ledger-worker are not on the map. Only HTTP calls and shared collections are.',
  ],
  ...g.build(),
  ids: {
    payments,
    ordersDb,
    checkout,
    ledger,
    ordersRoute,
    paymentsRoute,
    refundsRoute,
    orderService,
    chargeService,
    orderModel,
    orders,
    minorUnitsMigration,
    dropNameMigration,
    getOrder,
    postPayment,
    postRefund,
    ordersClient,
    paymentsClient,
    checkoutPage,
    orderSummary,
    postEntry,
    orderPaid,
    entries,
  },
};
