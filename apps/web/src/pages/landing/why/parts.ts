/** The parts of the repository and what leans on what. Positions are in rem on the floor plan. */

export type PartId = 'web' | 'api' | 'engine' | 'shared' | 'mongo';

export interface Part {
  id: PartId;
  name: string;
  role: string;
  what: string;
  stack: string[];
  uses: Array<{ id: PartId; how: string }>;
  /** Centre, width, depth, height and how far off the ground. */
  box: { x: number; z: number; w: number; d: number; h: number; y: number };
}

export const PARTS: Part[] = [
  {
    id: 'shared',
    name: 'packages/shared',
    role: 'The vocabulary',
    what: 'What a decision, a piece of evidence or a risk policy is, as types and as schemas that check real data. Everything else stands on it, so the server and the browser cannot drift apart.',
    stack: ['TypeScript', 'Zod'],
    uses: [],
    box: { x: 0, z: 0, w: 28.5, d: 10, h: 1.5, y: 0 },
  },
  {
    id: 'web',
    name: 'apps/web',
    role: 'This site and the workspace',
    what: 'Until the endpoints exist it also works out the sample data. Charts and 3D are hand-written, so no chart or 3D library is downloaded.',
    stack: [
      'React 19',
      'React Router',
      'Vite',
      'Tailwind CSS',
      'TanStack Query',
      'Radix',
      'WebGL2',
    ],
    uses: [
      { id: 'api', how: 'JSON over HTTP, with session cookies' },
      { id: 'shared', how: 'Types' },
    ],
    box: { x: -9.5, z: 0, w: 7.5, d: 6, h: 3.25, y: 1.5 },
  },
  {
    id: 'api',
    name: 'apps/api',
    role: 'The only part that talks to the outside',
    what: 'It owns accounts, data and every call to another service. It runs as an ordinary server or as a single serverless function.',
    stack: ['Node.js', 'Express 5', 'Mongoose', 'Zod', 'Pino', 'Octokit'],
    uses: [
      { id: 'mongo', how: 'Documents, audit chain and job queue' },
      { id: 'shared', how: 'Types and schemas' },
      { id: 'engine', how: 'Plain function calls' },
    ],
    box: { x: 0, z: 0, w: 7.5, d: 6, h: 5, y: 1.5 },
  },
  {
    id: 'engine',
    name: 'packages/engine',
    role: 'Source code in, findings out',
    what: 'Plain functions without network, disk or clock, so the same input always gives the same result and the result can be tested.',
    stack: ['TypeScript compiler API', 'YAML'],
    uses: [{ id: 'shared', how: 'Types and the node ids of the graph' }],
    box: { x: 9.5, z: 0, w: 7.5, d: 6, h: 3.25, y: 1.5 },
  },
  {
    id: 'mongo',
    name: 'MongoDB',
    role: 'One store for everything',
    what: 'Records, the audit chain and the job queue share one database. For local development an in-memory server starts by itself, so nothing has to be installed.',
    stack: ['MongoDB', 'mongodb-memory-server'],
    uses: [],
    box: { x: 0, z: 11, w: 7, d: 4.5, h: 2.5, y: 0 },
  },
];
