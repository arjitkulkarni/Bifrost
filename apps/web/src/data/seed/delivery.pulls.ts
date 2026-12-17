import { contractCheck, migrationCheck, previewCheck, runnerCheck } from './evidence';
import { DELIVERY, DRIVER, OPS, TRACK } from './delivery.graph';
import { batchedPositions, positionsTtl } from './delivery.positions';
import type { PullSpec } from './pull';

const n = DELIVERY.ids;

const readEta: PullSpec = {
  number: 77,
  title: 'Read arrival times from the new ETA endpoint',
  body: 'Replaces the estimate that the console calculated itself. Falls back to "No estimate" when the service has none.',
  author: 'nadia',
  branch: 'nhaddad/eta-endpoint',
  openedDaysAgo: 4.1,
  decisionMinutes: 5.2,
  files: [
    ['src/api/shipments.ts', 'modified', 18, 2],
    ['src/views/EtaPanel.tsx', 'modified', 12, 39],
  ],
  limitations: [
    'The ETA path is assembled at runtime, so the match with GET /v1/shipments/:id/eta is inferred.',
  ],
  unresolved: [
    {
      file: 'src/api/shipments.ts',
      line: 20,
      message: 'builds the URL from two template strings.',
    },
  ],
  evidence: [
    contractCheck({
      repoKey: OPS,
      about: [n.getEta, n.shipmentsClient, n.etaPanel, n.ops],
      status: 'warning',
      severity: 'low',
      title: 'arrivesAt can be null and the panel formats it',
      summary:
        'The service returns `string | null`. EtaPanel handles null, but its type says `string`, so the next reader will not know.',
      file: 'src/views/EtaPanel.tsx',
      line: 17,
      durationMs: 610,
      contract: {
        endpoint: 'GET /v1/shipments/:id/eta',
        producer: { repoKey: TRACK, file: 'src/routes/shipments.ts', line: 31 },
        before: '{ arrivesAt: string | null; basis: string }',
        after: '{ arrivesAt: string | null; basis: string }',
        consumers: [
          {
            repoKey: OPS,
            file: 'src/views/EtaPanel.tsx',
            line: 17,
            reads: 'eta.arrivesAt',
            code: 'const arrivesAt: string = eta.arrivesAt;',
          },
        ],
      },
    }),
    runnerCheck('tests', {
      repoKey: OPS,
      about: [n.etaPanel, n.ops],
      status: 'passed',
      title: '33 of 33 console tests passed',
      summary: 'Covers an estimate, no estimate and a failed request.',
      durationMs: 6_800,
      run: { command: 'npm test', exitCode: 0, total: 33, passed: 33, failed: 0, skipped: 0 },
    }),
    runnerCheck('build', {
      repoKey: OPS,
      about: [n.ops],
      status: 'passed',
      title: 'The console builds',
      summary: 'Type check and production build finished without errors.',
      durationMs: 15_100,
      run: { command: 'npm run build', exitCode: 0 },
    }),
    previewCheck({
      repoKey: OPS,
      about: [n.etaPanel, n.ops],
      status: 'warning',
      severity: 'low',
      title: 'The shipment page took 2.1 s',
      summary: 'All routes answered 200. One was slower than the 1.5 s limit.',
      durationMs: 4_300,
      preview: {
        deployment: 'ops-console preview',
        routes: [
          { path: '/shipments', expectStatus: 200, status: 200, durationMs: 310 },
          { path: '/shipments/shp_2207', expectStatus: 200, status: 200, durationMs: 2_118 },
        ],
      },
    }),
  ],
  approvals: [
    {
      by: 'ines',
      action: 'approve',
      comment: 'Fine with the slow first load. Please fix the type in a follow-up.',
      hoursAfterOpen: 9,
    },
  ],
};

const mapRenderer: PullSpec = {
  number: 45,
  title: 'Upgrade the map renderer to version 5',
  body: 'Version 4 no longer gets security fixes. The marker interface changed.',
  author: 'kenji',
  branch: 'kwatabe/map-v5',
  openedDaysAgo: 5.7,
  decisionMinutes: 11,
  files: [
    ['package.json', 'modified', 1, 1],
    ['src/components/MapView.tsx', 'modified', 33, 28],
  ],
  evidence: [
    runnerCheck('typecheck', {
      repoKey: DRIVER,
      about: [n.mapView, n.driver],
      status: 'failed',
      severity: 'medium',
      title: '2 type errors in MapView.tsx',
      summary: 'MarkerOptions.anchor no longer accepts a string.',
      file: 'src/components/MapView.tsx',
      line: 52,
      durationMs: 9_700,
      run: {
        command: 'npm run typecheck',
        exitCode: 2,
        failures: [
          {
            file: 'src/components/MapView.tsx',
            line: 52,
            name: 'TS2322',
            message: "Type 'string' is not assignable to type 'AnchorPoint'.",
          },
          {
            file: 'src/components/MapView.tsx',
            line: 88,
            name: 'TS2339',
            message: "Property 'flyTo' does not exist on type 'Camera'.",
          },
        ],
      },
    }),
    runnerCheck('build', {
      repoKey: DRIVER,
      about: [n.mapView, n.driver],
      status: 'failed',
      severity: 'medium',
      title: 'The driver app does not build',
      summary: 'The build stops at the same two type errors.',
      durationMs: 12_400,
      run: {
        command: 'npm run build',
        exitCode: 1,
        logExcerpt:
          'src/components/MapView.tsx(52,7): error TS2322\nsrc/components/MapView.tsx(88,14): error TS2339',
      },
    }),
    runnerCheck('tests', {
      repoKey: DRIVER,
      about: [n.driver],
      status: 'not_run',
      title: 'Tests were not started',
      summary: 'The job stops when the type check fails.',
      run: { command: 'npm test', exitCode: null },
    }),
    migrationCheck({
      repoKey: DRIVER,
      about: [n.driver],
      status: 'skipped',
      required: false,
      title: 'No migration in this repository',
      summary: 'driver-app stores nothing, so the check was left out.',
      migration: {
        file: 'migrations/',
        operations: [],
        hasDown: false,
        destructive: false,
        up: null,
        down: null,
      },
    }),
  ],
  fix: {
    title: 'Move to the new marker and camera interface',
    commitMessage: 'Use AnchorPoint and camera.moveTo from version 5',
    description: 'Replaces the string anchors with AnchorPoint values and flyTo with moveTo.',
    files: [['src/components/MapView.tsx', 'modified', 9, 9]],
    results: [
      runnerCheck('typecheck', {
        repoKey: DRIVER,
        about: [n.mapView, n.driver],
        status: 'passed',
        title: 'The driver app compiles',
        summary: 'tsc found no errors.',
        durationMs: 9_300,
        run: { command: 'npm run typecheck', exitCode: 0 },
      }),
      runnerCheck('build', {
        repoKey: DRIVER,
        about: [n.mapView, n.driver],
        status: 'passed',
        title: 'The driver app builds',
        summary: 'The bundle is 38 KB smaller than with version 4.',
        durationMs: 21_000,
        run: { command: 'npm run build', exitCode: 0 },
      }),
      runnerCheck('tests', {
        repoKey: DRIVER,
        about: [n.mapView, n.driver],
        status: 'passed',
        title: '52 of 52 app tests passed',
        summary: 'Includes the marker tests.',
        durationMs: 9_900,
        run: { command: 'npm test', exitCode: 0, total: 52, passed: 52, failed: 0, skipped: 0 },
      }),
    ],
  },
};

export const DELIVERY_PULLS = {
  [TRACK]: [batchedPositions, positionsTtl],
  [OPS]: [readEta],
  [DRIVER]: [mapRenderer],
};
