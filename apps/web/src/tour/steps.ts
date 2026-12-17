import { CANONICAL_PULL_REQUEST_ID, stableId } from '@/data/ids';
import type { TourId } from './session';

/**
 * What the tours say and do. They run in the real app on the sample workspace: a step names a page,
 * the part to point at, and the buttons that move the story on. tour.test.tsx plays every tour from
 * the first step to the last, so a renamed button fails a test and not a visitor.
 *
 * This file is only data, because /tryme shows the same steps as a plan. What a step has to
 * achieve is in proofs.ts.
 */

export type Move =
  /** `when` is something that has to be on the page before. */
  { click: string; when?: string } | { type: string; text: string };

interface Content {
  /** Address in the app. Parameters that are not named here stay as they are. */
  at: string;
  /** CSS selector of the part that the step is about. */
  target: string;
  title: string;
  text: string;
  act?: { label: string; moves: readonly Move[] };
  /** The result of the button is the next step, so the tour goes there by itself. */
  movesOn?: true;
  /** For a result that takes longer to look at than most. */
  resultMs?: number;
  /** Nothing to press: the step is over when the workspace has got that far. */
  waits?: string;
}

export interface Step extends Content {
  id: StepId;
  chapter: string;
}

export interface Tour {
  id: TourId;
  name: string;
  steps: readonly Step[];
}

/** The rename that breaks the other repository, and one that only needs a second pair of eyes. */
export const BLOCKED_PULL = CANONICAL_PULL_REQUEST_ID;
export const WAITING_PULL = stableId('pr:acme/customer-api#186');
const PROJECT = stableId('project:customer');

const REPORT = `/app/pull-requests/${BLOCKED_PULL}`;
const REVIEW = `/app/pull-requests/${WAITING_PULL}`;
const DECISION = 'section[aria-label="Decision"]';
const CHAIN = 'section[aria-label="The hash chain"]';
/** A dialog of the app. The step before opens it. */
export const DIALOG = '[role="dialog"][data-state="open"]';
const TAB_PANEL = '[role="tabpanel"]';
const RELEASE_CHANNEL = 'li[aria-label="Release channel"]';

// ── the steps, by what they show ──

const S = {
  queue: {
    at: '/app',
    target: 'section[aria-labelledby="mine"] ol > li',
    title: 'Start with what is stuck',
    text: 'The overview sorts every open change by risk and says what each one is waiting for. The first one was stopped before anybody merged it.',
    act: { label: 'Open the report', moves: [{ click: '[data-tour="open-report"]' }] },
    movesOn: true,
  },
  decision: {
    at: REPORT,
    target: DECISION,
    title: 'One answer, with the reason next to it',
    text: 'The author renamed a field. All 24 tests of this repository passed. The web app lives in another repository and still reads the old name.',
  },
  impact: {
    at: `${REPORT}?tab=impact`,
    target: TAB_PANEL,
    title: 'See how far the change reaches',
    text: 'Changed parts are on the left, production is on the right. The path runs from the database through the API into two pages of the web app.',
    act: { label: 'Play the spread', moves: [{ click: '[data-tour="spread"]' }] },
    resultMs: 6_500,
  },
  evidence: {
    at: `${REPORT}?tab=evidence`,
    target: '[data-tour="callers"]',
    title: 'The file, the line and the field',
    text: 'These are the places that would break. Nobody had to search for them: the code of both repositories was read and compared.',
  },
  gates: {
    at: `${REPORT}?tab=risk`,
    target: '#gates',
    title: 'Fixed rules decide, not a language model',
    text: 'One closed gate blocks the change, however low the score is. The same evidence always gives the same answer, so you can check it by hand.',
  },
  readFix: {
    at: REPORT,
    target: '[role="group"][aria-label="Next step"]',
    title: 'You are told what to do next',
    text: 'This bar always holds the next step for the person looking. Here a fix is prepared. Read it before it goes anywhere.',
    act: { label: 'Read the fix', moves: [{ click: '[data-tour="read-fix"]' }] },
    movesOn: true,
  },
  pushReadFix: {
    at: REPORT,
    target: DIALOG,
    title: 'Keep the old field for a while',
    text: 'The API will send both names, so the web app keeps working and can move over later. Pushing the fix makes a new commit on the branch.',
    act: { label: 'Push the fix', moves: [{ click: '[data-tour="push-read-fix"]' }] },
    movesOn: true,
  },
  pushFix: {
    at: REPORT,
    target: '[role="group"][aria-label="Next step"]',
    title: 'Push the prepared fix',
    text: 'The API will send the old and the new name, so nothing breaks while the web app moves over. This makes a new commit on the branch.',
    act: { label: 'Push the fix', moves: [{ click: '[data-tour="push-fix"]' }] },
    movesOn: true,
  },
  checks: {
    at: REPORT,
    target: DECISION,
    title: 'Every check runs again',
    text: 'A new commit needs new proof, so the old result is turned over until all checks have reported. Watch the plates come back one by one.',
    waits: 'Waiting for the checks',
  },
  explanation: {
    at: `${REPORT}?tab=explanation`,
    target: TAB_PANEL,
    title: 'The same result in plain words',
    text: 'Send this to somebody who does not read code. It links to the evidence it repeats, and it can never change the decision.',
  },
  timeline: {
    at: `${REPORT}?tab=timeline`,
    target: TAB_PANEL,
    title: 'What happened, in order',
    text: 'The block, your commit and the new decision are all here. Whoever picks this up next does not have to ask you.',
  },
  handOver: {
    at: REPORT,
    target: DECISION,
    title: 'Your part is done',
    text: 'The change is ready, and the report now asks for an approval. With your own code the same answer also appears on the pull request in GitHub.',
  },
  ownCode: {
    at: '/app/settings?tab=integrations',
    target: TAB_PANEL,
    title: 'Where your own code comes in',
    text: 'After you create an account, this is the place for your GitHub token. In the sample nothing is connected, so the page only says what each connection is for.',
  },
  approve: {
    at: `${REPORT}?tab=approvals`,
    target: '[data-tour="review"]',
    title: 'A person has the last word',
    text: 'The checks can stop a change but never release one. The approval counts for exactly this commit. A new commit would ask for a new approval.',
    act: {
      label: 'Approve this commit',
      moves: [
        {
          type: '[data-tour="review"] textarea',
          text: 'Both names are sent. Safe for the web app.',
        },
        { click: '[data-tour="review"] button[type="submit"]' },
      ],
    },
  },
  list: {
    at: '/app/pull-requests',
    target: '[data-tour="pull-list"][aria-busy="false"]',
    title: 'Every open change, one answer each',
    text: 'Blocked, incomplete, ready with warnings or ready. You can see at a glance what needs you, and filter by project, decision or state.',
  },
  warnings: {
    at: REVIEW,
    target: DECISION,
    title: 'Ready with warnings',
    text: 'Nothing blocks this change, but something deserves a look. The headline says what it is, and the bar below says that your approval is missing.',
  },
  factors: {
    at: `${REVIEW}?tab=risk`,
    target: '#factors',
    title: 'Where every point comes from',
    text: 'The score is a sum of six factors. Each line names the evidence behind its points. A score is for comparing changes, it is not a probability.',
  },
  approveWaiting: {
    at: `${REVIEW}?tab=approvals`,
    target: '[data-tour="review"]',
    title: 'Approve, ask for changes or block',
    text: 'Your review is stored with your name, your role and the commit. A blocked change cannot be approved here, only overridden by an admin with a reason.',
    act: {
      label: 'Approve this commit',
      moves: [
        { type: '[data-tour="review"] textarea', text: 'Read the warning, it is fine to release.' },
        { click: '[data-tour="review"] button[type="submit"]' },
      ],
    },
  },
  map: {
    at: `/app/projects/${PROJECT}?tab=graph`,
    target: TAB_PANEL,
    title: 'One map across repositories',
    text: 'A project holds the repositories that ship together. Pick any part to see what depends on it, also in code that another team owns.',
  },
  policy: {
    at: `/app/projects/${PROJECT}?tab=policy`,
    target: '#policy-preview',
    title: 'Change the rules without surprises',
    text: 'Weights, limits and gates belong to the project. When you move one, this list shows which open changes would get another decision before you save.',
  },
  release: {
    at: '/app/releases?outcome=pending',
    target: 'li:has([data-tour="record-outcome"])',
    title: 'Say how the release went',
    text: 'A merged change is not the end. These releases are live, and nobody has said yet whether they held.',
    act: { label: 'Record an outcome', moves: [{ click: '[data-tour="record-outcome"]' }] },
    movesOn: true,
  },
  outcome: {
    at: '/app/releases',
    target: DIALOG,
    title: 'One click closes the loop',
    text: 'Healthy, degraded, incident or rolled back. The score is later compared with these answers, so it has to prove that it is worth something.',
    act: {
      label: 'Record it as healthy',
      moves: [
        { click: '#record-outcome input[value="healthy"]' },
        { click: 'button[form="record-outcome"]' },
      ],
    },
  },
  calibration: {
    at: '/app/analytics',
    target: 'section[aria-labelledby="calibration"]',
    title: 'Does the score mean anything?',
    text: 'This page compares scores with real outcomes, and it says so when there are too few of them to be sure. Here the outcomes are sample data.',
  },
  roles: {
    at: '/app/settings?tab=members',
    target: '#role-matrix',
    title: 'Who may do what',
    text: 'Five roles, each one including those before it. Developers run checks, reviewers approve, admins override and set the rules.',
  },
  webhook: {
    at: '/app/automations',
    target: RELEASE_CHANNEL,
    title: 'Other tools hear about it',
    text: 'Choose which events go to which address: a chat channel, a ticket system or an n8n workflow. Send a test to see the exact request.',
    act: {
      label: 'Send a test',
      moves: [{ click: `${RELEASE_CHANNEL} [data-tour="test-webhook"]` }],
    },
    movesOn: true,
  },
  signed: {
    at: '/app/automations',
    target: DIALOG,
    title: 'Every message is signed',
    text: 'The receiver can check that the request really came from here and was not changed on the way. In the sample it is built and signed, but not sent.',
  },
  tamper: {
    at: '/app/audit',
    target: CHAIN,
    title: 'Now let us cheat',
    text: 'Everything you saw was written into this log. Somebody with access to the database could rewrite the blocked decision. The tour does exactly that.',
    act: { label: 'Forge the entry', moves: [{ click: '[data-tour="tamper"]' }] },
  },
  caught: {
    at: '/app/audit',
    target: CHAIN,
    title: 'Can anybody tell?',
    text: 'The log now claims that the change was ready from the start. Every entry carries the fingerprint of the one before, so let us calculate them all again.',
    act: { label: 'Verify the chain', moves: [{ click: '[data-tour="verify"]' }] },
  },
  restored: {
    at: '/app/audit',
    target: CHAIN,
    title: 'Caught, and put right',
    text: 'The check points at the one entry that was forged. With the original text back, all fingerprints have to fit again.',
    act: {
      label: 'Restore and verify',
      moves: [
        { click: '[data-tour="restore"]' },
        { click: '[data-tour="verify"]', when: '[data-tour="tamper"]' },
      ],
    },
  },
} satisfies Record<string, Content>;

export type StepId = keyof typeof S;

const chapter = (name: string, ...ids: StepId[]): Step[] =>
  ids.map((id) => ({ id, chapter: name, ...S[id] }));

export const TOURS: Record<TourId, Tour> = {
  autopilot: {
    id: 'autopilot',
    name: 'Autopilot',
    steps: [
      ...chapter('Catch', 'queue', 'decision'),
      ...chapter('Understand', 'impact', 'evidence', 'gates'),
      ...chapter('Fix', 'pushFix', 'checks'),
      ...chapter('Release', 'approve', 'webhook', 'signed'),
      ...chapter('Prove', 'tamper', 'caught', 'restored'),
    ],
  },
  author: {
    id: 'author',
    name: 'Author tour',
    steps: [
      ...chapter('Notice', 'queue', 'decision'),
      ...chapter('Understand', 'impact', 'evidence', 'gates'),
      ...chapter('Fix', 'readFix', 'pushReadFix', 'checks'),
      ...chapter('Hand over', 'explanation', 'timeline', 'handOver', 'ownCode'),
    ],
  },
  lead: {
    id: 'lead',
    name: 'Release tour',
    steps: [
      ...chapter('Decide', 'list', 'warnings', 'factors', 'approveWaiting'),
      ...chapter('Set the rules', 'map', 'policy', 'roles'),
      ...chapter('Learn', 'release', 'outcome', 'calibration'),
      ...chapter('Prove', 'webhook', 'signed', 'tamper', 'caught', 'restored'),
    ],
  },
};

/** The chapters of a tour in order, with the number of steps in each. */
export function chaptersOf({ steps }: Tour): Array<{ name: string; first: number; steps: Step[] }> {
  const chapters: Array<{ name: string; first: number; steps: Step[] }> = [];
  steps.forEach((step, i) => {
    const last = chapters.at(-1);
    if (last?.name === step.chapter) last.steps.push(step);
    else chapters.push({ name: step.chapter, first: i, steps: [step] });
  });
  return chapters;
}

// ── time ──

const MS_PER_WORD = 240;
const words = (text: string) => text.split(/\s+/).length;
/** How long somebody needs to read a step and look at what it points to. */
export const readingTime = ({ title, text }: Step) =>
  1_500 + words(`${title} ${text}`) * MS_PER_WORD;

/** After a button was pressed the result needs a moment as well. */
const RESULT_MS = 2_200;
export const resultTime = ({ resultMs }: Step) => resultMs ?? RESULT_MS;

/** Minutes for a whole tour, rounded up, at normal speed. */
export function minutesOf({ steps }: Tour): number {
  const ms = steps.reduce(
    (sum, step) =>
      sum + readingTime(step) + (step.act || step.waits ? resultTime(step) + 1_500 : 0),
    0,
  );
  return Math.ceil(ms / 60_000);
}
