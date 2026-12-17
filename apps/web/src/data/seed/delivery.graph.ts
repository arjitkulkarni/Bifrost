import { graphBuilder } from './graphBuilder';

/** Delivery tracking: one service, the driver app that writes positions and the console that reads them. */

export const TRACK = 'acme/tracking-service';
export const DRIVER = 'acme/driver-app';
export const OPS = 'acme/ops-console';

const g = graphBuilder();
g.repository(TRACK);
g.repository(DRIVER);
g.repository(OPS);

const tracking = g.component(TRACK, 'tracking', 'Tracking service', 'service', 'high', [
  'src/routes/**',
  'src/services/**',
  'src/models/**',
]);
const geo = g.component(TRACK, 'geo', 'Geo library', 'shared', 'medium', ['src/lib/geo/**']);
const driver = g.component(DRIVER, 'driver', 'Driver app', 'frontend', 'high', ['src/**']);
const ops = g.component(OPS, 'ops', 'Operations console', 'frontend', 'low', ['src/**']);

const positionsRoute = g.module(tracking, 'src/routes/positions.ts');
const shipmentsRoute = g.module(tracking, 'src/routes/shipments.ts');
const etaService = g.module(tracking, 'src/services/etaService.ts');
const positionService = g.module(tracking, 'src/services/positionService.ts');
const distance = g.module(geo, 'src/lib/geo/distance.ts');
const positions = g.collection(tracking, 'positions');
const shipments = g.collection(tracking, 'shipments');
const ttlMigration = g.migration(tracking, 'migrations/20261201140000-positions-ttl.js', positions);
g.link(positionsRoute, 'imports', positionService, { line: 5 });
g.link(shipmentsRoute, 'imports', etaService, { line: 4 });
g.link(etaService, 'imports', distance, { line: 2 });
g.link(etaService, 'reads', positions, { line: 26 });
g.link(positionService, 'writes', positions, { line: 37 });
g.link(shipmentsRoute, 'reads', shipments, { line: 17 });

const postPositions = g.endpoint(tracking, 'POST', '/v1/positions', [[positionsRoute, 15]]);
const getShipment = g.endpoint(tracking, 'GET', '/v1/shipments/:id', [[shipmentsRoute, 12]]);
const getEta = g.endpoint(tracking, 'GET', '/v1/shipments/:id/eta', [[shipmentsRoute, 31]]);
g.envVar(tracking, 'MAPS_API_BASE', [[etaService, 7]]);
g.testSuite(tracking, 'tests/positions.test.ts', [positionsRoute, positionService]);
g.testSuite(tracking, 'tests/eta.test.ts', [etaService, distance]);
g.environment(TRACK, 'production', [tracking]);

const positionsClient = g.module(driver, 'src/api/positions.ts');
const routeScreen = g.module(driver, 'src/screens/RouteScreen.tsx');
const mapView = g.module(driver, 'src/components/MapView.tsx');
g.link(routeScreen, 'imports', positionsClient, { line: 4 });
g.link(routeScreen, 'imports', mapView, { line: 5 });
g.link(positionsClient, 'consumes', postPositions, { line: 18 });

const shipmentsClient = g.module(ops, 'src/api/shipments.ts');
const etaPanel = g.module(ops, 'src/views/EtaPanel.tsx');
g.link(etaPanel, 'imports', shipmentsClient, { line: 3 });
g.link(shipmentsClient, 'consumes', getShipment, { line: 12 });
g.link(shipmentsClient, 'consumes', getEta, {
  line: 20,
  confidence: 'inferred',
  note: 'The path is assembled from two template strings.',
});

export const DELIVERY = {
  key: 'delivery',
  name: 'Delivery tracking',
  slug: 'delivery-tracking',
  description: 'Driver positions, arrival times and the console that operations works in.',
  createdDaysAgo: 149,
  limitations: [
    'ops-console assembles the ETA path at runtime (src/api/shipments.ts:20). The edge to that endpoint is inferred.',
  ],
  ...g.build(),
  ids: {
    tracking,
    geo,
    driver,
    ops,
    positionsRoute,
    shipmentsRoute,
    etaService,
    positionService,
    distance,
    positions,
    ttlMigration,
    shipments,
    postPositions,
    getShipment,
    getEta,
    positionsClient,
    routeScreen,
    mapView,
    shipmentsClient,
    etaPanel,
  },
};
