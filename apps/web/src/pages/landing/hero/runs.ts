import type { SceneEdge, SceneNode, SceneStatus } from '@/scene/types';
import type { DecisionKey, Mark } from '../icons';

/**
 * The hero's bridge: ten parts and the production site of the two example repositories, and four
 * pull requests that the running API has decided on, one for each decision. Written by hand,
 * because the recorded answers are far too big for a first download. The ids are the real files, and
 * the labels say what they are for, so that the picture needs no technical words. landing.test.tsx checks that
 * each one leads to its decision, and scores the first two again with the engine.
 */

export const LAYERS = ['Stored data', 'Records system', 'Requests', 'Website', 'Customers'];

const part = (id: string, layer: number, kind: string, label: string): SceneNode => ({
  id,
  label,
  layer,
  kind,
});

/** Ordered by importance: narrow screens label only the first few. */
export const NODES: SceneNode[] = [
  part('userService.ts', 1, 'module', 'Customer details'),
  part('UserCard.tsx', 3, 'component', 'Customer page'),
  part('UserList.tsx', 3, 'component', 'Customer list'),
  part('one', 2, 'endpoint', 'Asks for one customer'),
  part('list', 2, 'endpoint', 'Asks for all customers'),
  part('users', 0, 'collection', 'Customer names'),
  part('checks', 1, 'check', 'Tests'),
  part('package.json', 1, 'module', 'Outside tools'),
  part('migration', 0, 'migration', 'Data update'),
  part('api/users.ts', 3, 'module', 'Link to the records'),
  part('live', 4, 'environment', 'Live site'),
];

/** `from` depends on `to`. */
export const EDGES: SceneEdge[] = [
  ['migration', 'users'],
  ['userService.ts', 'users'],
  ['checks', 'userService.ts'],
  ['checks', 'package.json'],
  ['one', 'userService.ts'],
  ['list', 'userService.ts'],
  ['api/users.ts', 'one'],
  ['api/users.ts', 'list'],
  ['UserCard.tsx', 'one'],
  ['UserList.tsx', 'list'],
  ['live', 'UserCard.tsx'],
  ['live', 'UserList.tsx'],
  ['live', 'checks'],
].map(([from, to]) => ({ from: from!, to: to! }));

export interface Run {
  /** What the pull request does, on its button. */
  label: string;
  /** Where the change starts on the bridge. */
  origin: string;
  commit: string;
  title: string;
  decision: DecisionKey;
  score: number;
  outcomes: Record<string, SceneStatus>;
  found: Array<[mark: Mark, what: string]>;
  because: string;
}

/** Everything the web app consumes, with the same outcome on each part. */
const web = (status: SceneStatus) => ({
  'api/users.ts': status,
  'UserCard.tsx': status,
  'UserList.tsx': status,
});
const changedData = { migration: 'changed', 'userService.ts': 'changed' } as const;
const changedResponse = { one: 'changed', list: 'changed' } as const;
const ownTests = 'The records system passes all of its own tests';
const stillThere = 'The website still gets everything it needs';

export const RUNS: Run[] = [
  {
    label: 'Rename “Name”',
    origin: 'users',
    commit: 'ad6f78d',
    title: 'Rename “Name” to “Full name”',
    decision: 'BLOCKED',
    score: 44.4,
    outcomes: { ...changedData, ...web('failed'), one: 'failed', list: 'failed', checks: 'passed' },
    found: [
      ['passed', ownTests],
      ['failed', 'The customer page on the website loses the name'],
      ['failed', 'The customer list on the website loses every name'],
    ],
    because: 'The usual tests look at one program at a time, so they see nothing wrong.',
  },
  {
    label: 'Keep both labels',
    origin: 'users',
    commit: '06e5cb6',
    title: 'Rename it, but keep the old label too',
    decision: 'READY_WITH_WARNINGS',
    score: 19.4,
    outcomes: {
      ...changedData,
      ...changedResponse,
      ...web('passed'),
      checks: 'passed',
      migration: 'warning',
    },
    found: [
      ['passed', ownTests],
      ['passed', stillThere],
      ['warning', 'Customer data that is already stored gets rewritten'],
    ],
    because: 'The old label stays until the website has moved over.',
  },
  {
    label: 'Add a detail',
    origin: 'userService.ts',
    commit: '519c66c',
    title: 'Add the date a customer joined',
    decision: 'READY',
    score: 16,
    outcomes: { ...changedResponse, ...web('passed'), checks: 'passed' },
    found: [
      ['passed', ownTests],
      ['passed', stillThere],
    ],
    because: 'Something new was added, and nothing that the website uses went away.',
  },
  {
    label: 'Add an outside tool',
    origin: 'package.json',
    commit: '3cd9282',
    title: 'Use a tool from outside the program',
    decision: 'INCOMPLETE',
    score: 10,
    outcomes: { checks: 'unknown' },
    found: [
      ['unknown', 'Code check: no result'],
      ['unknown', 'Automatic tests: no result'],
    ],
    because: 'The tool is not installed where the tests run, so they could not start.',
  },
];

/** The parts with what the pull request led to. Without one, nothing has an outcome. */
export const nodesFor = (run: Run | null): SceneNode[] =>
  run ? NODES.map((n) => ({ ...n, status: run.outcomes[n.id] })) : NODES;
