/**
 * What exists, checked against the repository on 16 December 2026. Nothing else on the page states
 * whether a part is finished, so when that changes, one `state` changes here.
 *
 * The states follow the rule of the product: what was not tried is never shown as working.
 */

export type BuildState = 'works' | 'untried' | 'missing';

export const STATES: Record<BuildState, { label: string; meaning: string }> = {
  works: {
    label: 'Works',
    meaning: 'Runs on the API or in this web app today, and tests cover it.',
  },
  untried: {
    label: 'Only against stand-ins',
    meaning: 'Finished and tested, but never used with a real account or host.',
  },
  missing: { label: 'Not there', meaning: 'Does not exist, so do not plan with it.' },
};

export interface Item {
  state: BuildState;
  name: string;
  /** Where to read it, from the root of the repository. */
  path: string | null;
  what: string;
}
export interface Group {
  name: string;
  items: Item[];
}

const works = (name: string, path: string, what: string): Item => ({
  state: 'works',
  name,
  path,
  what,
});
const untried = (name: string, path: string, what: string): Item => ({
  state: 'untried',
  name,
  path,
  what,
});
const missing = (name: string, path: string | null, what: string): Item => ({
  state: 'missing',
  name,
  path,
  what,
});

export const INVENTORY: Group[] = [
  {
    name: 'From a pull request to a decision',
    items: [
      works(
        'Reading the code',
        'packages/engine/src/extract',
        'Endpoints, requests, data models, migrations and variables, from TypeScript and JavaScript. Nothing is run for it.',
      ),
      works(
        'One map of all repositories',
        'packages/engine/src/graph',
        'Connects what one repository offers with what another one uses, and follows a change along those links.',
      ),
      works(
        'Breaking changes',
        'packages/engine/src/contracts',
        'Compares what an endpoint returns before and after with the fields that other code reads.',
      ),
      works(
        'Choosing the checks',
        'packages/engine/src/plan',
        'Picks the checks that fit what the change reaches, and gives a reason for each.',
      ),
      works(
        'Gates, score and decision',
        'packages/engine/src/risk',
        'Fixed rules without a model. The same evidence always gives the same answer.',
      ),
      works(
        'A policy for each project',
        'apps/api/src/modules/projects/policy.ts',
        'Weights, limits, gates and approvals. Before you save, you see which open pull requests would get another decision.',
      ),
      works(
        'Approvals and overrides',
        'apps/api/src/modules/pullRequests/approvals.ts',
        'They count for one exact commit. An override takes an admin and a reason.',
      ),
      works(
        'Releases and analytics',
        'apps/api/src/modules/releases',
        'People record how a release went, and the charts compare that with the score it had.',
      ),
    ],
  },
  {
    name: 'Checks that run code',
    items: [
      works(
        'On your own computer',
        'apps/api/src/providers/runners/localRunner.ts',
        'Type check, tests, build and migrations of local repositories, for development. It is not a sandbox, and production refuses it.',
      ),
      untried(
        'In GitHub Actions',
        'runner/bifrost-runner.mjs',
        'A workflow and a small program for your repository. They get a read-only token and no secrets.',
      ),
      untried(
        'On a preview deployment',
        'apps/api/src/modules/pipeline/preview.ts',
        'Calls the routes you name, and compares the status and the JSON fields of the answers.',
      ),
    ],
  },
  {
    name: 'Connections',
    items: [
      untried(
        'GitHub',
        'apps/api/src/providers/github',
        'Reads both sides of a pull request, receives signed webhooks, sets a commit status and keeps one comment up to date.',
      ),
      untried(
        'Vercel variables',
        'apps/api/src/providers/vercel',
        'Compares the variables that the code needs with those that exist. It reads their names and never a value.',
      ),
      untried(
        'Explanations by xAI Grok',
        'apps/api/src/modules/ai/grokProvider.ts',
        'Optional. The model gets results and no source code, and it cannot change a decision.',
      ),
      works(
        'Explanations without a model',
        'apps/api/src/modules/ai/explain',
        'Fixed rules write them from the evidence. This is what you get unless you enter a key.',
      ),
      works(
        'Signed webhooks and API keys',
        'apps/api/src/modules/automations',
        'Six kinds of events for a chat or a script, tried again while the receiver is down.',
      ),
      untried(
        'Two workflows for n8n',
        'automations/n8n',
        'A message for every blocked pull request, and a timer for hosts without a running process.',
      ),
    ],
  },
  {
    name: 'Accounts and safety',
    items: [
      works(
        'Organisations and roles',
        'apps/api/src/modules/orgs',
        'Five roles, from viewer to owner. What belongs to another organisation looks as if it did not exist.',
      ),
      works(
        'Sessions',
        'apps/api/src/modules/auth',
        'Cookies that scripts cannot read, and refresh tokens that work only once.',
      ),
      works(
        'Audit log',
        'apps/api/src/modules/audit',
        'Every entry is sealed with the hash of the one before. The server and your browser can both check the chain.',
      ),
      works(
        'Stored secrets',
        'apps/api/src/lib/crypto.ts',
        'Encrypted with AES-256-GCM, never shown again and kept out of the logs.',
      ),
      works(
        'Requests to other servers',
        'apps/api/src/lib/guardedFetch.ts',
        'Only to public addresses, so nobody can reach the inside of your network through Bifröst.',
      ),
      missing(
        'Mail and single sign-on',
        null,
        'No invitations and no password reset by mail. People register first, then an admin adds them.',
      ),
    ],
  },
  {
    name: 'Running it',
    items: [
      works(
        'Everything on one computer',
        'scripts/dev-demo.mjs',
        'One command starts the API, the web app, a database in memory and two example repositories.',
      ),
      works(
        'Web app',
        'apps/web',
        'Every screen works with the real API, and with a sample workspace that needs no account.',
      ),
      works(
        'Job queue in MongoDB',
        'apps/api/src/jobs',
        'Ten kinds of jobs, taken with a lease and tried again. After a crash another process goes on.',
      ),
      works(
        'One process in production',
        'apps/api/src/web.ts',
        'The API serves the web app as well. The production build has run on one computer so far.',
      ),
      untried(
        'Hosting on Vercel',
        'vercel.json',
        'A test covers the entry point. There was no real deployment yet.',
      ),
      missing(
        'A hosted version',
        null,
        'There is nothing to sign up for on the internet. You run it yourself.',
      ),
      missing(
        'A description of the API',
        'apps/api/src/docs/openapi.ts',
        'The OpenAPI document is still an empty frame.',
      ),
    ],
  },
];

export const ALL_ITEMS = INVENTORY.flatMap((g) => g.items);
export const countOf = (state: BuildState) => ALL_ITEMS.filter((i) => i.state === state).length;

/** What it cannot do, or not prove. Each of them can make a decision less certain. */
export const LIMITS: Array<{ name: string; what: string }> = [
  {
    name: 'No real accounts so far',
    what: 'GitHub, Vercel and xAI were not available while this was built. What talks to them is tested against stand-ins written from their documentation.',
  },
  {
    name: 'TypeScript and JavaScript only',
    what: 'Endpoints of Express and Next.js, or from an OpenAPI document. Requests with fetch, axios, React Query, SWR and clients that you name. GraphQL, tRPC and RTK Query are not read, and the report says so.',
  },
  {
    name: 'It knows what you connect',
    what: 'A consumer in a repository that nobody connected cannot be found. The connected ones are compared at the last commit of their default branch.',
  },
  {
    name: 'Very large repositories are cut',
    what: 'It reads up to 3,000 files of a repository and none above 400 KB. The report names that gap.',
  },
  {
    name: 'A test result is a claim',
    what: 'It comes from the code of the pull request. Somebody who may push can forge it, so a person still has to review. Code from forks is never run.',
  },
  {
    name: 'The score is not a probability',
    what: 'It adds up risk points. The weights are a judgement that each project can change, and no large set of real releases stands behind them.',
  },
];
