import { errorMessage } from '@/lib/api';
import { formatDuration, formatNumber, pluralize } from '@/lib/format';
import type { ChainCheck } from './chain';
import type { ApiCheck } from './useChainCheck';

/**
 * What the page says about the chain, from everything that is known. In a live workspace there are
 * two results, one from this browser and one from the API, and the sentence never claims more than
 * the one that covers an entry has found.
 */

export interface ChainFacts {
  isLive: boolean;
  /** Numbers of the first and the last entry that are loaded. */
  first: number;
  last: number;
  check: ChainCheck | null;
  api: ApiCheck | null;
  /** The entries are being read again, which comes before the check. */
  reading: boolean;
  /** The entry the replay has reached and the last one it goes to. Null when nothing is replayed. */
  replay: { at: number; to: number } | null;
  /** Why the check could not start. */
  problem: Error | null;
  /** Sample only. */
  tamperedSeq: number | null;
  restoredSeq: number | null;
}

export interface Verdict {
  kind: 'idle' | 'working' | 'holds' | 'breaks' | 'failed' | 'altered';
  title: string;
  text: string;
}

export function verdictOf(facts: ChainFacts): Verdict {
  const { check, reading, replay, problem, tamperedSeq, restoredSeq, last } = facts;
  if (reading) {
    return {
      kind: 'working',
      title: 'Reading the entries again',
      text: 'A check is only worth something when it starts from what is stored now.',
    };
  }
  if (replay) {
    return {
      kind: 'working',
      title: `Recalculating entry ${formatNumber(replay.at)} of ${formatNumber(replay.to)}`,
      text: 'Each hash is worked out again from the entry and the hash before it.',
    };
  }
  if (check) {
    const verdict =
      check.brokenSeq === null ? whenItHolds(facts, check) : whenItBreaks(facts, check);
    return { ...verdict, text: `${verdict.text}${writtenSince(covered(facts, check), last)}` };
  }
  if (problem) {
    return {
      kind: 'failed',
      title: 'The check could not start',
      text: `${errorMessage(problem)} Nothing was checked.`,
    };
  }
  if (tamperedSeq !== null) {
    return {
      kind: 'altered',
      title: `Entry ${tamperedSeq} was rewritten in storage`,
      text: 'The log shows the new text as if nothing happened. Verify the chain to see what gives it away.',
    };
  }
  if (restoredSeq !== null) {
    return {
      kind: 'idle',
      title: `Entry ${restoredSeq} has its original text back`,
      text: 'Verify the chain again to see it hold.',
    };
  }
  return {
    kind: 'idle',
    title: `${pluralize(last, 'entry', 'entries')}, not checked yet`,
    text: `Every block carries the hash of the block before it, so changing one breaks the link to the next.${
      facts.first > 1 ? ` The newest ${formatNumber(last - facts.first + 1)} are drawn here.` : ''
    }`,
  };
}

/** The last entry that a check has seen. The two do not read at exactly the same moment. */
const covered = ({ api }: ChainFacts, check: ChainCheck) =>
  Math.max(check.last, api?.state === 'done' && api.result.valid ? api.result.checked : 0);

const writtenSince = (checked: number, last: number) =>
  last > checked
    ? ` ${pluralize(last - checked, 'entry was', 'entries were')} written since. Verify again to include ${last - checked === 1 ? 'it' : 'them'}.`
    : '';

function whenItHolds(facts: ChainFacts, check: ChainCheck): Verdict {
  const { isLive, api } = facts;
  const total = formatNumber(check.total);
  const isWhole = check.first === 1;
  if (!isLive) {
    return {
      kind: 'holds',
      title: `The chain holds: ${total} of ${total} entries match`,
      text: `The hashing took ${formatDuration(check.ms)}. It was replayed slower so you could follow it.`,
    };
  }
  if (api?.state === 'done' && !api.result.valid) return onlyTheApiFoundABreak(check, api.result);
  if (api?.state === 'done') {
    const all = formatNumber(covered(facts, check));
    const sawTheSame = api.result.checked === check.last;
    return {
      kind: 'holds',
      title: `The chain holds: ${all} of ${all} entries match`,
      text: [
        isWhole
          ? `This browser and the API each worked out every hash${sawTheSame ? ' and found the same' : ''}.`
          : `The API worked out every hash, and this browser the newest ${total}.`,
        ...(sawTheSame ? [] : ['One of them started later and saw a newer entry.']),
      ].join(' '),
    };
  }
  const apiSays =
    api?.state === 'checking' ? 'The API is still checking.' : 'The API gave no result.';
  return {
    kind: 'holds',
    title: isWhole
      ? `The chain holds: ${total} of ${total} entries match`
      : `The newest ${total} entries match`,
    text: isWhole
      ? `That is the result of this browser. ${apiSays}`
      : `The ${formatNumber(check.first - 1)} before them are not loaded, so only the API can check those. ${apiSays}`,
  };
}

/** The entries this browser has are in order. The API has read the same ones, or more. */
function onlyTheApiFoundABreak(
  check: ChainCheck,
  { firstBrokenSeq }: { firstBrokenSeq: number | null },
): Verdict {
  const at = firstBrokenSeq ?? 0;
  if (at >= check.first && at <= check.last) return disagreement(at, 'the API');
  const breaks = {
    kind: 'breaks',
    title: `The chain breaks at entry ${formatNumber(at)}`,
  } as const;
  return at < check.first
    ? {
        ...breaks,
        text: `The API found it. This browser has only loaded the entries from ${formatNumber(check.first)} on. They fit together, but they rest on a chain that is broken before them.`,
      }
    : { ...breaks, text: 'The API found it in an entry that this browser has not read yet.' };
}

function whenItBreaks({ api }: ChainFacts, check: ChainCheck): Verdict {
  const at = check.brokenSeq!;
  if (api?.state === 'done' && api.result.valid) return disagreement(at, 'this browser');
  return {
    kind: 'breaks',
    title: `The chain breaks at entry ${formatNumber(at)}`,
    text: [reasonOf(check), standing(check)].filter(Boolean).join(' '),
  };
}

const disagreement = (seq: number, finder: 'the API' | 'this browser'): Verdict => ({
  kind: 'breaks',
  title: `The two checks disagree about entry ${formatNumber(seq)}`,
  text: `Only ${finder} found that it does not match. Verify again. If this stays, the database and this page do not hold the same entry.`,
});

/** Why the entry does not fit, as far as the hashes can tell. */
function reasonOf({ flaw, first, matched, brokenSeq }: ChainCheck): string {
  const before = first + matched - 1;
  const at = brokenSeq!;
  const missing = at - before - 1;
  if (flaw === 'gap' && missing > 0) {
    const what =
      missing === 1
        ? `Entry ${before + 1} is missing`
        : `Entries ${before + 1} to ${at - 1} are missing`;
    return before === 0
      ? `${what}: the log starts with entry ${at}.`
      : `${what}: entry ${at} comes right after entry ${before}.`;
  }
  if (flaw === 'gap') return 'Its number does not follow the one before.';
  if (flaw === 'link')
    return `It was written on top of another hash than the one entry ${before} has now, so one of the two was exchanged.`;
  return 'What it says no longer gives the hash that was recorded for it, so it was changed afterwards.';
}

/** What the break means for the rest. */
function standing({ matched, last, brokenSeq }: ChainCheck): string {
  const after = last - brokenSeq!;
  const before =
    matched === 0
      ? ''
      : matched === 1
        ? 'The entry before it matches. '
        : `The ${formatNumber(matched)} entries before it match. `;
  if (after === 0) return `${before}It is the latest entry, so nothing rests on it yet.`;
  return after === 1
    ? `${before}The entry after it rests on it, so it proves nothing.`
    : `${before}The ${formatNumber(after)} after it rest on it, so they prove nothing.`;
}
