import {
  contractCheck,
  environmentCheck,
  migrationCheck,
  runnerCheck,
  securityCheck,
} from './evidence';
import { DELIVERY, DRIVER, OPS, TRACK } from './delivery.graph';
import type { PullSpec } from './pull';

const n = DELIVERY.ids;

const positionsContract = {
  endpoint: 'POST /v1/positions',
  producer: { repoKey: TRACK, file: 'src/routes/positions.ts', line: 15 },
  before: '{ accepted: boolean }',
  consumers: [
    {
      repoKey: DRIVER,
      file: 'src/api/positions.ts',
      line: 24,
      reads: 'result.accepted',
      code: 'if (!result.accepted) retryLater(position);',
    },
  ],
};

export const batchedPositions: PullSpec = {
  number: 131,
  title: 'Accept batched positions from drivers',
  body: 'Drivers without signal queue positions on the phone. The route now takes up to 200 in one request and answers with a result per item.',
  author: 'jonas',
  branch: 'jfeldt/position-batches',
  openedDaysAgo: 1.4,
  decisionMinutes: 6.6,
  files: [
    ['src/routes/positions.ts', 'modified', 46, 12],
    ['src/services/positionService.ts', 'modified', 38, 9],
    ['tests/positions.test.ts', 'modified', 52, 6],
  ],
  contractChanged: [['POST /v1/positions', 'results added, accepted kept']],
  evidence: [
    contractCheck({
      repoKey: TRACK,
      about: [n.postPositions, n.positionsClient, n.driver],
      status: 'passed',
      title: 'driver-app still gets accepted',
      summary:
        'The response keeps `accepted` and adds `results`. The driver app reads only `accepted`.',
      durationMs: 530,
      contract: {
        ...positionsContract,
        after: '{ accepted: boolean; results: { index: number; accepted: boolean }[] }',
        addedFields: ['results'],
      },
    }),
    runnerCheck('tests', {
      repoKey: TRACK,
      about: [n.positionsRoute, n.positionService, n.tracking],
      status: 'failed',
      severity: 'high',
      title: '1 of 74 service tests failed',
      summary:
        'A batch with one invalid position is rejected as a whole. The specification says the valid ones are kept.',
      file: 'tests/positions.test.ts',
      line: 118,
      durationMs: 8_700,
      run: {
        command: 'npm test',
        exitCode: 1,
        total: 74,
        passed: 73,
        failed: 1,
        skipped: 0,
        failures: [
          {
            file: 'tests/positions.test.ts',
            line: 118,
            name: 'keeps valid positions when one is invalid',
            message: 'expected 4 stored positions, received 0',
          },
        ],
      },
    }),
    runnerCheck('typecheck', {
      repoKey: TRACK,
      about: [n.tracking],
      status: 'passed',
      title: 'The service compiles',
      summary: 'tsc found no errors.',
      durationMs: 7_100,
      run: { command: 'npm run typecheck', exitCode: 0 },
    }),
    securityCheck({
      repoKey: TRACK,
      about: [n.positionsRoute, n.tracking],
      status: 'failed',
      severity: 'high',
      title: 'Driver positions are written to the log',
      summary:
        'The new debug line logs the whole batch. Positions with a driver id are personal data.',
      file: 'src/routes/positions.ts',
      line: 33,
      durationMs: 1_500,
      security: {
        scannedFiles: 3,
        findings: [
          {
            file: 'src/routes/positions.ts',
            line: 33,
            rule: 'personal-data-in-logs',
            message: "logger.info({ batch: req.body }, 'positions received')",
          },
        ],
      },
    }),
  ],
  fix: {
    title: 'Keep valid positions and log only the count',
    commitMessage: 'Store valid positions in a mixed batch and log the batch size',
    description:
      'Validates each position on its own and replaces the logged body with the number of items.',
    files: [
      ['src/routes/positions.ts', 'modified', 12, 8],
      ['src/services/positionService.ts', 'modified', 9, 4],
    ],
    results: [
      runnerCheck('tests', {
        repoKey: TRACK,
        about: [n.positionsRoute, n.positionService, n.tracking],
        status: 'passed',
        title: '74 of 74 service tests passed',
        summary: 'A mixed batch now stores its 4 valid positions and reports the invalid one.',
        durationMs: 8_900,
        run: { command: 'npm test', exitCode: 0, total: 74, passed: 74, failed: 0, skipped: 0 },
      }),
      securityCheck({
        repoKey: TRACK,
        about: [n.positionsRoute, n.tracking],
        status: 'passed',
        title: 'No personal data in the log',
        summary: 'The line logs the number of positions and the request id.',
        durationMs: 1_500,
        security: { scannedFiles: 3, findings: [] },
      }),
    ],
  },
  approvals: [
    {
      by: 'mara',
      action: 'block',
      comment:
        'Positions must not reach the log store. Please remove the line before anything else.',
      hoursAfterOpen: 2,
    },
  ],
};

export const positionsTtl: PullSpec = {
  number: 128,
  title: 'Delete driver positions after 30 days',
  body: 'Adds a TTL index. Arrival times only need the last hour of positions.',
  author: 'jonas',
  branch: 'jfeldt/positions-ttl',
  openedDaysAgo: 13.8,
  decisionMinutes: 5.9,
  files: [
    ['migrations/20261201140000-positions-ttl.js', 'added', 14, 0],
    ['tests/eta.test.ts', 'modified', 18, 0],
  ],
  schemaChanged: [['positions', 'expires 30 days after recordedAt']],
  evidence: [
    migrationCheck({
      repoKey: TRACK,
      about: [n.ttlMigration, n.positions, n.tracking],
      status: 'passed',
      title: 'The index is created and removed cleanly',
      summary:
        'Up and down ran on 500 positions. Documents older than 30 days are deleted on purpose.',
      durationMs: 3_800,
      migration: {
        file: 'migrations/20261201140000-positions-ttl.js',
        operations: [
          {
            kind: 'createIndex',
            collection: 'positions',
            field: 'recordedAt',
            destructive: true,
            line: 7,
          },
        ],
        hasDown: true,
        destructive: true,
        up: { status: 'passed', documents: 500, durationMs: 1_200 },
        down: { status: 'passed', documents: 500, durationMs: 900, mismatches: 0 },
      },
    }),
    runnerCheck('tests', {
      repoKey: TRACK,
      about: [n.etaService, n.tracking],
      status: 'passed',
      title: '72 of 72 service tests passed',
      summary: 'A new case checks the estimate when old positions are gone.',
      durationMs: 8_300,
      run: { command: 'npm test', exitCode: 0, total: 72, passed: 72, failed: 0, skipped: 0 },
    }),
    contractCheck({
      repoKey: TRACK,
      about: [
        n.getEta,
        n.getShipment,
        n.postPositions,
        n.shipmentsClient,
        n.positionsClient,
        n.ops,
        n.driver,
      ],
      status: 'passed',
      title: 'Responses are unchanged',
      summary: 'ops-console and driver-app read the same fields as before.',
      durationMs: 520,
      contract: {
        endpoint: 'GET /v1/shipments/:id/eta',
        producer: { repoKey: TRACK, file: 'src/routes/shipments.ts', line: 31 },
        before: '{ arrivesAt: string | null; basis: string }',
        after: '{ arrivesAt: string | null; basis: string }',
        consumers: [
          { repoKey: OPS, file: 'src/views/EtaPanel.tsx', line: 17, reads: 'eta.arrivesAt' },
        ],
      },
    }),
    environmentCheck({
      repoKey: TRACK,
      about: [n.tracking],
      status: 'passed',
      title: 'No new variables',
      summary: 'MAPS_API_BASE is defined in preview and production.',
      durationMs: 270,
      environment: {
        required: ['MAPS_API_BASE'],
        environments: { production: ['MAPS_API_BASE'], preview: ['MAPS_API_BASE'] },
        missing: [],
      },
    }),
  ],
  approvals: [
    {
      by: 'tobias',
      action: 'approve',
      comment: 'Matches the retention rule we agreed with the drivers.',
      hoursAfterOpen: 18,
    },
  ],
  finished: { state: 'merged', hoursAfterOpen: 21, by: 'jonas' },
  release: { outcome: 'healthy', note: 'The collection went from 41 GB to 6 GB overnight.' },
};
