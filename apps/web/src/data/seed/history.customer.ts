import { API, WEB } from './customer.graph';
import { row, type HistoryRow } from './history.rows';

export const CUSTOMER_HISTORY: HistoryRow[] = [
  row(API, 148, 'Return 404 for unknown user ids', 'kenji', 88.2, 19, ['src/routes/users.ts'], {
    outcome: 'healthy',
  }),
  row(
    WEB,
    71,
    'Paginate the customer list',
    'nadia',
    85.4,
    30,
    ['src/pages/CustomerListPage.tsx', 'src/api/users.ts'],
    { outcome: 'healthy' },
  ),
  row(API, 153, 'Index users by email', 'jonas', 77.2, 12, ['src/models/User.ts'], {
    schema: 'users',
    outcome: 'healthy',
  }),
  row(
    WEB,
    78,
    'Move form labels above the fields',
    'nadia',
    69.3,
    9,
    ['src/pages/SignInPage.tsx'],
    { outcome: 'healthy' },
  ),
  row(
    API,
    158,
    'Return the plan as a literal type',
    'kenji',
    65.1,
    22,
    ['src/services/userService.ts'],
    { outcome: 'healthy' },
  ),
  row(API, 163, 'Log slow database queries', 'jonas', 57.1, 14, ['src/models/User.ts'], {
    outcome: 'healthy',
  }),
  row(
    WEB,
    83,
    'Replace the date library',
    'nadia',
    55.5,
    25,
    ['src/pages/CustomerPage.tsx', 'src/admin/SessionsPage.tsx'],
    {
      found: {
        build: [
          'failed',
          'medium',
          'The build fails because two pages still import the old library.',
        ],
      },
      closed: true,
    },
  ),
  row(
    API,
    167,
    'Sign sessions with a longer secret',
    'jonas',
    49.2,
    21,
    ['src/services/sessionService.ts'],
    {
      found: {
        security: ['passed', 'info', 'The secret comes from the environment and is never logged.'],
      },
      outcome: 'healthy',
    },
  ),
  row(
    WEB,
    87,
    'Show an empty state for new accounts',
    'nadia',
    41.2,
    8,
    ['src/pages/CustomerListPage.tsx'],
    { outcome: 'healthy' },
  ),
  row(
    API,
    171,
    'Rename plan to tier',
    'kenji',
    39.9,
    47,
    ['src/services/userService.ts', 'src/models/User.ts'],
    {
      schema: 'users',
      found: {
        contract: [
          'failed',
          'critical',
          'customer-web reads user.plan in two pages. The field is gone from the response.',
        ],
      },
      contract: {
        before: "{ id: string; name: string; email: string; plan: 'free' | 'pro' }",
        after: "{ id: string; name: string; email: string; tier: 'free' | 'pro' }",
        removedFields: ['plan'],
        addedFields: ['tier'],
        possibleRenames: [{ from: 'plan', to: 'tier' }],
        consumers: [
          { repoKey: WEB, file: 'src/pages/CustomerPage.tsx', line: 33, reads: 'user.plan' },
        ],
      },
      closed: true,
    },
  ),
  row(API, 175, 'List the newest sessions first', 'kenji', 31.5, 16, ['src/routes/sessions.ts'], {
    outcome: 'healthy',
  }),
  row(
    WEB,
    91,
    'Remember the last opened customer',
    'nadia',
    23.9,
    14,
    ['src/pages/CustomerPage.tsx'],
    { outcome: 'healthy' },
  ),
  row(
    API,
    178,
    'Delete sessions after 90 days',
    'jonas',
    15.5,
    23,
    ['src/services/sessionService.ts'],
    { schema: 'sessions', outcome: 'healthy' },
  ),
  row(WEB, 95, 'Sort customers by name', 'nadia', 3.4, 10, ['src/pages/CustomerListPage.tsx'], {}),
];
