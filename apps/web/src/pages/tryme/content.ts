import type { TourId } from '@/tour/session';

/** The texts of /tryme. What the tours themselves say is in src/tour/steps.ts. */

export interface RoleCard {
  tour: Exclude<TourId, 'autopilot'>;
  title: string;
  text: string;
  points: readonly string[];
  action: string;
}

export const ROLES: readonly RoleCard[] = [
  {
    tour: 'author',
    title: 'I write the code',
    text: 'All of your tests are green, and your change was stopped anyway. Find out why, and get it through.',
    points: [
      'Find the line in another repository that your change breaks',
      'Read the prepared fix and push it',
      'Watch every check run again for the new commit',
      'Hand the change over for approval',
    ],
    action: 'Take the author tour',
  },
  {
    tour: 'lead',
    title: 'I decide what is released',
    text: 'Others propose changes, and you answer for what reaches the customers. See what you have in hand for that.',
    points: [
      'Read a warning and approve one exact commit',
      'Set the rules for a project, and see what they would change',
      'Record how a release went, so the score has to prove itself',
      'Forge an entry in the audit log, and get caught',
    ],
    action: 'Take the release tour',
  },
];

export const HOW: ReadonlyArray<{ title: string; text: string }> = [
  {
    title: 'It is the real app',
    text: 'No video and no pictures. The tour opens the pages you would use, with a made-up company in them, and presses the same buttons you can press.',
  },
  {
    title: 'It checks itself',
    text: 'After every button the tour reads the workspace and only goes on when the result is really there. At the end you get a receipt with the entries of the audit log.',
  },
  {
    title: 'You can take the wheel',
    text: 'Click anywhere in the app and the autopilot stops. Go on by yourself with the buttons or the arrow keys, or let it play on from where you are.',
  },
];

// ── one change, from the idea to the customers ──

export interface Stage {
  title: string;
  author?: string;
  system?: string;
  lead?: string;
  /** Where this can be seen in the app. */
  place: { label: string; to: string };
}

export const WORKFLOW: readonly Stage[] = [
  {
    title: 'A change is proposed',
    author: 'Opens a pull request on GitHub, the same way as always.',
    system: 'Hears about it from GitHub and adds it to the list.',
    place: { label: 'Pull requests', to: '/app/pull-requests' },
  },
  {
    title: 'The code is read',
    system:
      'Compares both sides of the change and follows it into every connected repository. Nothing is run for this.',
    place: { label: 'Projects', to: '/app/projects' },
  },
  {
    title: 'The checks run',
    system:
      'Starts the type check, tests, build and migration in GitHub Actions of the repository. A check that did not run is never shown as passed.',
    place: { label: 'Report, Evidence', to: 'report:evidence' },
  },
  {
    title: 'A decision is made',
    author: 'Gets the answer on the pull request, as a commit status and a comment.',
    system:
      'Applies the gates first and then adds up the score. The same evidence gives the same answer.',
    lead: 'Sees the decision and the one thing that led to it.',
    place: { label: 'Report, Risk', to: 'report:risk' },
  },
  {
    title: 'A blocked change is repaired',
    author: 'Opens the file and the line from the report, repairs it and pushes again.',
    system: 'Drops the old result, because a new commit needs new proof, and starts over.',
    place: { label: 'Report, Timeline', to: 'report:timeline' },
  },
  {
    title: 'A person approves',
    system: 'Counts only approvals for the commit that is there now.',
    lead: 'Approves, asks for changes or blocks. An admin can override a decision, but has to give a reason.',
    place: { label: 'Report, Approvals', to: 'report:approvals' },
  },
  {
    title: 'It is released',
    author: 'Merges the pull request.',
    system: 'Creates a release and tells your chat or other tools with a signed message.',
    place: { label: 'Automations', to: '/app/automations' },
  },
  {
    title: 'The result is written down',
    system: 'Compares the scores with what really happened.',
    lead: 'Says how it went: healthy, degraded, incident or rolled back.',
    place: { label: 'Releases', to: '/app/releases' },
  },
  {
    title: 'All of it stays provable',
    system:
      'Chains every step into the audit log, each entry with the fingerprint of the one before.',
    lead: 'Verifies the chain. A forged entry is named by its number.',
    place: { label: 'Audit log', to: '/app/audit' },
  },
];

// ── the pages, in the order of the navigation ──

export const PAGE_NOTES: Record<string, { question: string; text: string; tryThis: string }> = {
  '/app': {
    question: 'What needs me now?',
    text: 'Open changes sorted by risk, each with its next step and the button for it.',
    tryThis: 'Open the report of the first change.',
  },
  '/app/pull-requests': {
    question: 'Can this change be released?',
    text: 'Every change with its decision. A report has six tabs: Impact, Evidence, Risk, Explanation, Approvals and Timeline.',
    tryThis: 'Open #184 and read the prepared fix.',
  },
  '/app/projects': {
    question: 'What depends on what?',
    text: 'Repositories that ship together, the map between them, their components, and the policy with its weights, limits and gates.',
    tryThis: 'Change a weight in the policy and see which open changes would get another decision.',
  },
  '/app/releases': {
    question: 'Did it hold?',
    text: 'Merged changes with their deployments and what became of them.',
    tryThis: 'Record the outcome of a release that still waits for one.',
  },
  '/app/analytics': {
    question: 'Is the score worth anything?',
    text: 'How decisions were reached, what the checks caught, and whether high scores really were the risky ones.',
    tryThis: 'Compare the score with the outcomes.',
  },
  '/app/automations': {
    question: 'Who else should know?',
    text: 'Webhooks tell other tools about six kinds of events. With an API key, a script or an n8n workflow can ask and report back.',
    tryThis: 'Send a test and check its signature in your own terminal.',
  },
  '/app/audit': {
    question: 'Who did what, and is the log genuine?',
    text: 'Every action with its person and time, in a chain that breaks when somebody changes an old entry.',
    tryThis: 'Tamper with an entry, then verify the chain.',
  },
  '/app/settings': {
    question: 'Who may do what, and what is connected?',
    text: 'Account, organisation, members and roles, the connections to GitHub and Vercel, background work and the sample data.',
    tryThis: 'Click through the roles to see what each one may do.',
  },
};

// ── how to read a report ──

export const DECISIONS = [
  {
    decision: 'BLOCKED',
    means: 'A gate failed, or the score reached 75.',
    todo: 'Fix the cause. The report names the file and the line.',
  },
  {
    decision: 'INCOMPLETE',
    means: 'Proof is missing, for example because a required check did not run.',
    todo: 'Run the missing check. Not knowing is never counted as good.',
  },
  {
    decision: 'READY_WITH_WARNINGS',
    means: 'Nothing blocks, but there is a warning, or the score is 25 or higher.',
    todo: 'Read the warning, then let somebody approve it.',
  },
  {
    decision: 'READY',
    means: 'Something was really checked, nothing failed and nothing is missing.',
    todo: 'Approve it and merge.',
  },
] as const;

/** The default policy. Every project can set its own. */
export const FACTORS = [
  { name: 'API contract', weight: 25, asks: 'Does somebody still read what is now gone?' },
  { name: 'Dependencies', weight: 20, asks: 'How much else does the change reach?' },
  { name: 'Tests', weight: 20, asks: 'Did tests, types and build pass?' },
  { name: 'Migration', weight: 15, asks: 'Is stored data changed, and can it go back?' },
  { name: 'Environment', weight: 10, asks: 'Is a variable missing, or a password in the code?' },
  { name: 'Preview', weight: 10, asks: 'Does the preview answer as it should?' },
] as const;

export const PEOPLE = [
  ['Viewer', 'reads the reports and changes nothing.'],
  ['Developer', 'has changes analysed and runs their checks again.'],
  ['Reviewer', 'approves or blocks changes and records how releases went.'],
  ['Admin', 'overrides decisions and looks after projects, settings and members.'],
  ['Owner', 'does what an admin does, and appoints the admins.'],
] as const;

// ── with your own code ──

export const OWN_CODE: ReadonlyArray<{ title: string; text: string; code?: string }> = [
  {
    title: 'Start it on your computer',
    text: 'You need Node.js and git. The first start downloads a MongoDB for development. Then create an account at localhost:5173/register. To begin with, choose “Use the example repositories”.',
    code: 'npm install\nnpm run dev:demo',
  },
  {
    title: 'Connect GitHub',
    text: 'Under Settings, Integrations, enter a token for your repositories. It needs to read contents, and to read and write pull requests, commit statuses, actions and webhooks. It is stored encrypted and never shown again.',
  },
  {
    title: 'Create a project',
    text: 'Connect every repository that belongs to the same product: the API, and all the applications that use it. A repository that is not connected cannot be searched.',
  },
  {
    title: 'Name your components and checks',
    text: 'Put a file called bifrost.config.json into the root of the default branch of each repository.',
    code: `{
  "version": 1,
  "components": [{
    "id": "api", "name": "Accounts API",
    "kind": "backend", "criticality": "high",
    "paths": ["src/**", "tests/**"]
  }],
  "checks": {
    "typecheck": { "command": "npm run typecheck" },
    "test": { "command": "npm test" }
  }
}`,
  },
  {
    title: 'Add the runner',
    text: 'Copy two files from the folder “runner” into your repository. The checks then run in your own GitHub Actions, and never on the server of Bifröst.',
  },
  {
    title: 'Open a pull request',
    text: 'It appears by itself when GitHub can reach your server. On your own computer, choose “Analyse a pull request” instead.',
  },
];

export const QUESTIONS: ReadonlyArray<{ question: string; answer: string }> = [
  {
    question: 'Is this the real product?',
    answer:
      'The pages, the scoring and the audit log are the ones you use after signing in. The company and its data are made up, and its checks are played back and not run. With your own repositories they really run.',
  },
  {
    question: 'Do I need an account, and is anything sent?',
    answer:
      'No to both. The sample lives in this browser. Nothing you do in it is sent anywhere, and nobody else sees it.',
  },
  {
    question: 'I have already changed the sample. Is that lost?',
    answer:
      'No. A tour puts your changes aside and starts with fresh data. When it is over, or when you close it, you can put everything back.',
  },
  {
    question: 'Can I stop in the middle?',
    answer:
      'At any time. The tour remembers its place in this tab, also when you reload the page. The cross closes it.',
  },
  {
    question: 'Which keys can I use?',
    answer:
      'The right arrow goes on and the left one goes back. In the app, Ctrl+K or ⌘K opens a search for pages, projects and pull requests.',
  },
  {
    question: 'Does an AI decide what is released?',
    answer:
      'No. Fixed rules decide, and a person approves. A language model can write the explanation if you connect one, but it cannot change a decision.',
  },
  {
    question: 'Does it work on a phone?',
    answer: 'Yes, everything works there too. On a larger screen you see more of it at once.',
  },
];
