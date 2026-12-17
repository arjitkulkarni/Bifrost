import { DRIVER, OPS, TRACK } from './delivery.graph';
import { PREVIEW_LATE, row, type HistoryRow } from './history.rows';

export const DELIVERY_HISTORY: HistoryRow[] = [
  row(TRACK, 101, 'Round distances to ten metres', 'jonas', 84.1, 8, ['src/lib/geo/distance.ts'], {
    outcome: 'healthy',
    note: 'Estimates moved by less than a minute.',
  }),
  row(
    DRIVER,
    29,
    'Show the next stop on the route screen',
    'nadia',
    75.6,
    33,
    ['src/screens/RouteScreen.tsx'],
    { outcome: 'healthy' },
  ),
  row(OPS, 58, 'Filter shipments by depot', 'nadia', 74, 15, ['src/api/shipments.ts'], {
    outcome: 'healthy',
  }),
  row(
    TRACK,
    106,
    'Cache arrival times for 30 seconds',
    'kenji',
    70.9,
    18,
    ['src/services/etaService.ts'],
    {
      found: {
        environment: [
          'warning',
          'medium',
          'ETA_CACHE_SECONDS is missing in preview. The code falls back to no cache.',
        ],
      },
      outcome: 'degraded',
      note: 'Arrival times were up to a minute old in the first hour.',
    },
  ),
  row(
    DRIVER,
    32,
    'Queue positions while offline',
    'jonas',
    62.2,
    49,
    ['src/api/positions.ts', 'src/screens/RouteScreen.tsx'],
    {
      found: { preview: PREVIEW_LATE },
      outcome: 'healthy',
    },
  ),
  row(
    TRACK,
    109,
    'Store positions as GeoJSON points',
    'jonas',
    58.8,
    30,
    ['src/services/positionService.ts', 'src/services/etaService.ts'],
    {
      schema: 'positions',
      found: {
        contract: [
          'failed',
          'critical',
          'ops-console reads position.lat and position.lng. Both moved into coordinates.',
        ],
        migration: ['failed', 'high', '`down` leaves 12 of 500 documents without coordinates.'],
        tests: ['warning', 'medium', '1 of 66 tests was retried before it passed.'],
        preview: PREVIEW_LATE,
      },
      contract: {
        before: '{ id: string; position: { lat: number; lng: number } }',
        after: '{ id: string; position: { type: string; coordinates: number[] } }',
        removedFields: ['position.lat', 'position.lng'],
        addedFields: ['position.type', 'position.coordinates'],
        consumers: [
          {
            repoKey: OPS,
            file: 'src/views/EtaPanel.tsx',
            line: 26,
            reads: 'shipment.position.lat',
          },
        ],
      },
      override: 'The console fix is merged and deploys in the same window.',
      outcome: 'degraded',
      note: 'The console followed four minutes later. Positions were missing from the map until then.',
    },
  ),
  row(OPS, 63, 'Open a shipment in a side panel', 'nadia', 52.3, 17, ['src/views/EtaPanel.tsx'], {
    outcome: 'healthy',
  }),
  row(
    TRACK,
    113,
    'Reject positions from the future',
    'kenji',
    50.9,
    10,
    ['src/routes/positions.ts'],
    {
      found: {
        contract: [
          'warning',
          'medium',
          'A rejected position now answers 422. driver-app treats every status except 200 as "retry later".',
        ],
      },
      outcome: 'degraded',
      note: 'Phones with a wrong clock retried the same position for an hour.',
    },
  ),
  row(
    DRIVER,
    36,
    'Ask for location access later',
    'nadia',
    42.8,
    13,
    ['src/screens/RouteScreen.tsx'],
    {
      outcome: 'rolled_back',
      note: 'Older phones never asked again after the first refusal. No check runs on a real phone.',
    },
  ),
  row(
    TRACK,
    117,
    'Estimate arrival from the last five positions',
    'jonas',
    38.1,
    24,
    ['src/services/etaService.ts'],
    { outcome: 'healthy' },
  ),
  row(
    OPS,
    67,
    'Refresh the shipment list every minute',
    'nadia',
    36.4,
    12,
    ['src/api/shipments.ts'],
    {
      found: { preview: PREVIEW_LATE },
      outcome: 'healthy',
    },
  ),
  row(DRIVER, 40, 'Dim the map at night', 'nadia', 28.3, 22, ['src/components/MapView.tsx'], {
    outcome: 'healthy',
  }),
  row(
    TRACK,
    122,
    'Send arrival times in UTC',
    'jonas',
    21.6,
    33,
    ['src/services/etaService.ts', 'src/routes/shipments.ts'],
    {
      found: {
        contract: [
          'warning',
          'medium',
          'arrivesAt keeps its type but changes from local time to UTC. ops-console prints it without converting.',
        ],
      },
      outcome: 'degraded',
      note: 'The console showed arrival times one hour early until the next morning.',
    },
  ),
  row(OPS, 72, 'Print a delivery note', 'nadia', 19.8, 18, ['src/views/EtaPanel.tsx'], {
    outcome: 'healthy',
  }),
  row(
    DRIVER,
    43,
    'Vibrate when a stop changes',
    'nadia',
    7.1,
    26,
    ['src/screens/RouteScreen.tsx'],
    {
      found: { preview: PREVIEW_LATE },
      outcome: 'healthy',
    },
  ),
  row(
    TRACK,
    130,
    'Accept positions without a speed',
    'kenji',
    2.7,
    17,
    ['src/routes/positions.ts'],
    {
      found: {
        contract: [
          'warning',
          'low',
          'speed is now optional in the stored document. Nothing reads it yet.',
        ],
      },
    },
  ),
  row(
    OPS,
    76,
    'Show the driver name on a shipment',
    'nadia',
    1.6,
    21,
    ['src/api/shipments.ts', 'src/views/EtaPanel.tsx'],
    {},
  ),
];
