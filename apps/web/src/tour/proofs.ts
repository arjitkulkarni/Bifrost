import { getActingUser } from '@/data/actor';
import { approvalState, derivePull, isReady, isRunActive } from '@/data/derive';
import type { WorkspaceState } from '@/data/types';
import { formatScore, shortSha } from '@/lib/format';
import type { Proof } from './session';
import { BLOCKED_PULL, DIALOG, WAITING_PULL, type StepId } from './steps';

/**
 * How the tour knows that a step has worked. It never trusts its own click: it reads the workspace,
 * or the result that the page shows, and only then goes on. What it finds is also the receipt at
 * the end of the tour.
 */

export interface World {
  state: WorkspaceState;
  /** Entries of the audit log after this number were written during the tour. */
  base: number;
  path: string;
}

export type Found = Omit<Proof, 'step'>;

type Check = (world: World) => Found | null;

const entryOf = ({ state, base }: World, action: string, target?: string) =>
  state.audit.findLast(
    (e) => e.seq > base && e.action === action && (target === undefined || e.target.id === target),
  )?.seq;

const isOpen = (selector: string) => document.querySelector(`${DIALOG} ${selector}`) !== null;
const verdict = () => document.querySelector('[data-verdict]')?.getAttribute('data-verdict');

function approved(world: World, id: string): Found | null {
  const entry = entryOf(world, 'approval.recorded', id);
  const pull = world.state.pulls[id];
  const approval = pull?.approvals.find(
    (a) => a.headSha === pull.headSha && a.action === 'approve',
  );
  if (entry === undefined || !pull || !approval) return null;
  const { policy, assessment } = derivePull(world.state, pull);
  if (!approvalState(pull, assessment.decision, policy, getActingUser()).approvedForRelease)
    return null;
  return {
    text: `${approval.user.name} approved commit ${shortSha(pull.headSha)}. It may be merged.`,
    entry,
  };
}

const pushed: Check = (world) => {
  const entry = entryOf(world, 'pull_request.synchronized', BLOCKED_PULL);
  return entry === undefined ? null : { entry };
};

export const CHECKS: Partial<Record<StepId, Check>> = {
  queue: ({ path }) => (path === `/app/pull-requests/${BLOCKED_PULL}` ? {} : null),

  decision: ({ state }) => {
    const pull = state.pulls[BLOCKED_PULL];
    if (!pull) return null;
    const { decision, score } = derivePull(state, pull).assessment;
    return decision === 'BLOCKED'
      ? { text: `Blocked before the merge, risk ${formatScore(score)} of 100.` }
      : null;
  },

  // The button is off while the animation runs.
  impact: () => (document.querySelector('[data-tour="spread"]:disabled') ? {} : null),

  readFix: () => (isOpen('[data-tour="push-read-fix"]') ? {} : null),
  pushReadFix: pushed,
  pushFix: pushed,

  checks: (world) => {
    const pull = world.state.pulls[BLOCKED_PULL];
    const entry = entryOf(world, 'decision.recorded', BLOCKED_PULL);
    if (!pull || entry === undefined || isRunActive(pull)) return null;
    const { decision, score } = derivePull(world.state, pull).assessment;
    return isReady(decision)
      ? {
          text: `Commit ${shortSha(pull.headSha)} is ready, risk ${formatScore(score)} of 100.`,
          entry,
        }
      : null;
  },

  approve: (world) => approved(world, BLOCKED_PULL),
  approveWaiting: (world) => approved(world, WAITING_PULL),

  release: () => (isOpen('#record-outcome') ? {} : null),
  outcome: (world) => {
    const entry = entryOf(world, 'release.outcome_recorded');
    return entry === undefined
      ? null
      : { text: 'The release is recorded as healthy, and counts from now on.', entry };
  },

  webhook: () => (document.querySelector(DIALOG) ? {} : null),
  signed: (world) => {
    const entry = entryOf(world, 'webhook.tested');
    return entry === undefined
      ? null
      : { text: 'A request was built and signed with HMAC-SHA256. It was not sent.', entry };
  },

  tamper: ({ state: { tampered } }) =>
    tampered && { text: `Entry ${tampered.seq} of the log was forged.` },
  caught: ({ state: { tampered } }) =>
    tampered && verdict() === 'breaks'
      ? { text: `The check found the forged entry: number ${tampered.seq}.` }
      : null,
  restored: ({ state }) =>
    !state.tampered && verdict() === 'holds'
      ? { text: `The original is back, and all ${state.audit.length} entries fit together.` }
      : null,
};
