import type { Types } from 'mongoose';
import { explainFacts } from '../src/modules/ai/explain';
import type { Standing } from '../src/modules/github/standing';
import { Job, type IJob, type IPullRequest } from '../src/db/models';
import { enqueue } from '../src/jobs/queue';
import { examine, type Change } from './ai.fixtures';
import { runJobsUntilIdle } from './helpers';
import { fakes } from './setup';

/** Queues a publication like the pipeline does, and runs it. */
export async function publish(
  pull: Pick<IPullRequest, '_id' | 'headSha' | 'organizationId'>,
  headSha = pull.headSha,
): Promise<IJob> {
  const job = await enqueue(
    'github.publish',
    { pullRequestId: String(pull._id), headSha },
    { organizationId: String(pull.organizationId) },
  );
  await runJobsUntilIdle();
  return readJob(job!._id);
}

export const readJob = async (_id: Types.ObjectId): Promise<IJob> =>
  (await Job.findById(_id).lean<IJob>())!;

export const lastStatus = () => fakes.github.statuses.at(-1);
export const comments = () => [...fakes.github.comments.values()];
export const comment = (): string => {
  const [only, ...others] = comments();
  if (!only || others.length > 0) throw new Error(`${comments().length} comments`);
  return only.body;
};

/** Where a commit stands, for tests that need no database. */
export function standingOf(change: Change | null, overrides: Partial<Standing> = {}): Standing {
  const facts = change && examine(change).facts;
  return {
    isWorking: false,
    hold: null,
    overriddenBy: null,
    approvals: { required: 1, counted: 1 },
    failure: null,
    decision: facts?.assessment.decision ?? null,
    explained: facts && { facts, explanation: explainFacts(facts) },
    modelText: null,
    ...overrides,
  };
}

const OWN_ADDRESS =
  /\]\((?:http:\/\/localhost:5173\/app\/pull-requests\/[0-9a-f]{24}|https:\/\/github\.com\/acme\/[\w-]+\/blob\/[0-9a-f]{40}\/[^()\s]*)\)/g;
const ACTIVE =
  /!\[|\]\(|\]\[|\]:|<|@\w|:\/\/|\bwww\.|(?:#|\bGH-)\d|&#|^\s{0,3}(?:#{1,6}\s|[-+*]\s\[[ x]\])/gim;

/**
 * Everything in a comment that GitHub would act on although it is not ours: links, images, HTML,
 * mentions and references. Reads a line like GitHub does: an escaped character is only a
 * character, and between backticks nothing counts.
 */
export function activeParts(body: string): string[] {
  const [first = '', ...rest] = body.split('\n');
  const isMarker = /^<!-- bifrost:readiness:[0-9a-f]{24} -->$/.test(first);
  return (isMarker ? rest : [first, ...rest]).flatMap((line) => {
    // The headings and the list of ways to fix something are ours.
    const own = line.replace(OWN_ADDRESS, ']').replace(/^### /, '');
    return outsideCode(own).match(ACTIVE) ?? [];
  });
}

function outsideCode(line: string): string {
  let text = '';
  for (let i = 0; i < line.length;) {
    if (line[i] === '\\') {
      text += ' ';
      i += 2;
      continue;
    }
    const fence = /^`+/.exec(line.slice(i))?.[0];
    if (!fence) {
      text += line[i++];
      continue;
    }
    const start = i + fence.length;
    const end = [...line.slice(start).matchAll(/`+/g)].find((m) => m[0].length === fence.length);
    text += ' ';
    i = end ? start + end.index + fence.length : start;
  }
  return text;
}
