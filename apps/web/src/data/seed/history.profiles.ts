import { CHECKOUT_WEB, LEDGER, PAY } from './checkout.graph';
import { API, WEB } from './customer.graph';
import { DRIVER, OPS, TRACK } from './delivery.graph';
import type { HistoryCheck } from './history.rows';

/** What each repository checks on a pull request, and how its checks word their results. */

export interface Profile {
  checks: HistoryCheck[];
  /** Size of the test suite today; older pull requests ran slightly fewer tests. */
  tests: number;
  variables: string[];
  route: string;
  /** Checked when the change itself does not reach an endpoint. */
  endpoint: string;
}

const service = (tests: number, variables: string[], route: string, endpoint: string): Profile => ({
  checks: ['contract', 'tests', 'typecheck', 'environment', 'preview'],
  tests,
  variables,
  route,
  endpoint,
});
const client = (tests: number, route: string, endpoint: string): Profile => ({
  checks: ['contract', 'tests', 'build', 'preview'],
  tests,
  variables: [],
  route,
  endpoint,
});

export const PROFILES: Record<string, Profile> = {
  [API]: service(24, ['MONGODB_URI', 'SESSION_SECRET'], '/api/health', 'GET /api/users/:id'),
  [WEB]: client(61, '/customers', 'GET /api/users/:id'),
  [PAY]: service(
    118,
    ['MONGODB_URI', 'PAYMENT_PROVIDER_KEY', 'WEBHOOK_SIGNING_SECRET'],
    '/healthz',
    'GET /v1/orders/:id',
  ),
  [CHECKOUT_WEB]: client(87, '/checkout', 'GET /v1/orders/:id'),
  [LEDGER]: {
    checks: ['tests', 'typecheck', 'integration', 'environment'],
    tests: 41,
    variables: ['MONGODB_URI', 'PAYMENTS_API_URL'],
    route: '/healthz',
    endpoint: 'GET /v1/orders/:id',
  },
  [TRACK]: service(74, ['MAPS_API_BASE'], '/healthz', 'GET /v1/shipments/:id'),
  [DRIVER]: client(52, '/', 'POST /v1/positions'),
  [OPS]: client(33, '/shipments', 'GET /v1/shipments/:id'),
};

/** Responses as they are today, and a field that consumers read, for contract checks that found no break. */
export const RESPONSES: Record<string, [shape: string, reads: string]> = {
  'GET /api/users': [
    "{ items: { id: string; name: string; email: string; plan: 'free' | 'pro' }[] }",
    'user.name',
  ],
  'GET /api/users/:id': [
    "{ id: string; name: string; email: string; plan: 'free' | 'pro' }",
    'user.name',
  ],
  'GET /api/sessions': ['{ items: { userId: string; expiresAt: string }[] }', 'session.expiresAt'],
  'POST /api/sessions': ['{ userId: string; expiresAt: string }', 'session.expiresAt'],
  'GET /v1/orders/:id': [
    '{ id: string; amount: number; currency: string; status: string }',
    'order.amount',
  ],
  'POST /v1/payments': ['{ id: string; status: string }', 'payment.status'],
  'GET /v1/shipments/:id': [
    '{ id: string; depot: string; position: { lat: number; lng: number } }',
    'shipment.depot',
  ],
  'GET /v1/shipments/:id/eta': ['{ arrivesAt: string | null; basis: string }', 'eta.arrivesAt'],
  'POST /v1/positions': ['{ accepted: boolean }', 'result.accepted'],
};

export const PASSED_TEXT: Record<HistoryCheck, [title: string, summary: string]> = {
  contract: [
    'Every field that is read is still there',
    'Compared the response with each place that reads it. Nothing was removed and no type changed.',
  ],
  tests: ['All tests passed', 'The full suite ran on the head commit.'],
  typecheck: ['The code compiles', 'tsc found no errors.'],
  build: ['The production build works', 'Type check and build finished without errors.'],
  environment: [
    'No new variables',
    'Every variable the code reads is defined in preview and production.',
  ],
  preview: ['The preview answers', 'The route returned 200.'],
  migration: [
    'The migration runs both ways',
    'Up and down ran on fixture documents. The documents after down match the originals.',
  ],
  security: [
    'No finding in the changed files',
    'The rules found no secret, missing authentication or personal data in logs.',
  ],
  integration: ['The flows work end to end', 'The suite ran against real dependencies.'],
};

export const PROBLEM_TITLES: Record<HistoryCheck, string> = {
  contract: 'A consumer reads something that changed',
  tests: 'The test run was not clean',
  typecheck: 'The code does not compile',
  build: 'The production build fails',
  environment: 'A variable is missing',
  preview: 'The preview has a problem',
  migration: 'The migration does not undo itself',
  security: 'The security rules found a problem',
  integration: 'The flows do not all work',
};
