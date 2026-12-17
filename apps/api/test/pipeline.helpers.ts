import type { Types } from 'mongoose';
import type { FileMap } from '@bifrost/engine';
import { OUTBOUND_EVENT_TYPES, type OutboundEventEnvelope } from '@bifrost/shared';
import {
  IntegrationConfig,
  Job,
  OutboundDelivery,
  OutboundWebhook,
  PullRequest,
  type IJob,
  type IPullRequest,
  type IRepository,
} from '../src/db/models';
import { drainJobs } from '../src/jobs/queue';
import { registerJobHandler } from '../src/jobs/registry';
import { encryptSecret } from '../src/lib/crypto';
import '../src/modules/pipeline/jobs';
import { requestAnalysis } from '../src/modules/pipeline/service';
import { clearModelCache } from '../src/modules/projects/repoModels';
import { upsertPullRequest } from '../src/modules/pullRequests/upsert';
import { passingResults, type FakeRunner, type FakeSourceProvider } from './fakes';
import {
  createProjectFixture,
  createRepositoryFixture,
  loginAs,
  resetDatabase,
  type TestSession,
} from './helpers';
import {
  API,
  BASE,
  HEAD,
  WEB,
  WEB_MAIN,
  apiFiles,
  tinyApi,
  tinyWeb,
  webFiles,
} from './pipeline.code';
import { fakes, resetFakes } from './setup';

export * from './pipeline.code';
export * from './pipeline.counts';

/**
 * Plays a project with two repositories through the real pipeline. The engine, the database and the
 * queue are real, and only the outside world is played. The steps after a decision belong to other
 * modules and do nothing here, except that an event leaves the row which says who has got it.
 */

for (const type of ['ai.explain', 'github.publish'] as const) {
  registerJobHandler(type, async () => undefined);
}
registerJobHandler('outbound.deliver', async ({ webhookId, event }) => {
  const { id, type, organizationId } = event as unknown as OutboundEventEnvelope;
  await OutboundDelivery.create({
    organizationId,
    webhookId,
    eventId: id,
    eventType: type,
    attempt: 1,
    status: 'delivered',
  });
});

// ── World ──────────────────────────────────────────────────────────────

export interface World {
  owner: TestSession;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  api: IRepository;
  web: IRepository;
  source: FakeSourceProvider;
  runner: FakeRunner;
}

/** How far the clock of the rules is ahead of the real one. */
let ahead = 0;

/** For beforeEach: an empty database, untouched fakes and no remembered code. */
export async function startOver(): Promise<void> {
  await resetDatabase();
  clearModelCache();
  ahead = 0;
  // A clock that goes on, because a frozen one would never reach the end of a pause.
  Object.defineProperty(resetFakes(), 'now', { get: () => new Date(Date.now() + ahead) });
}

export interface WorldOptions {
  provider?: 'local' | 'github';
  /** The example repositories, or a few lines with the same relation. */
  code?: 'examples' | 'tiny';
  owner?: TestSession;
}

/** A project with an API and the web app that reads it. Every check of the runner passes. */
export async function createWorld(opts: WorldOptions = {}): Promise<World> {
  const provider = opts.provider ?? 'local';
  const owner = opts.owner ?? (await loginAs('owner'));
  const { organizationId } = owner;
  const project = await createProjectFixture(owner);
  const add = async (fullName: string) =>
    (
      await createRepositoryFixture(owner, project._id, {
        fullName,
        provider,
        ...(provider === 'local' ? { localPath: `C:/repos/${fullName}` } : {}),
      })
    ).toObject() as IRepository;
  const api = await add(API);
  const web = await add(WEB);
  await listenToEvents(owner);

  const source = provider === 'local' ? fakes.localSource : fakes.githubSource;
  const isTiny = opts.code === 'tiny';
  source.addCommit(API, BASE, isTiny ? tinyApi : apiFiles, ['main']);
  source.addCommit(WEB, WEB_MAIN, isTiny ? tinyWeb : webFiles, ['main']);
  const runner = provider === 'local' ? fakes.localRunner : fakes.githubRunner;
  runner.resultFactory = passingResults;
  return { owner, organizationId, projectId: project._id, api, web, source, runner };
}

/** Stores a token of the organisation, as the settings page does. */
export const connect = (
  { organizationId, userId }: TestSession,
  provider: 'github' | 'vercel',
  settings: Record<string, unknown> = {},
) =>
  IntegrationConfig.create({
    organizationId,
    provider,
    status: 'connected',
    tokenEnc: encryptSecret(`token-of-${String(organizationId)}`),
    tokenLast4: '0000',
    settings,
    connectedBy: userId,
    connectedAt: new Date(),
  });

/** Events are only written down for somebody who listens, so that they can be counted. */
export const listenToEvents = ({ organizationId, userId }: TestSession) =>
  OutboundWebhook.create({
    organizationId,
    name: 'Everything',
    url: 'https://hooks.example.test/bifrost',
    events: [...OUTBOUND_EVENT_TYPES],
    secretEnc: encryptSecret('not-a-real-secret'),
    createdBy: userId,
  });

// ── Pull requests ──────────────────────────────────────────────────────

export interface PullInput {
  files: FileMap;
  headSha?: string;
  baseSha?: string;
  number?: number;
  headBranch?: string;
  title?: string;
  fromFork?: boolean;
  repository?: IRepository;
  eventAt?: Date;
}

/** Stores the commit and the pull request the way an event of GitHub would. */
export async function pushPull(world: World, input: PullInput): Promise<IPullRequest> {
  const repository = input.repository ?? world.api;
  const headSha = input.headSha ?? HEAD;
  const headBranch = input.headBranch ?? 'rename-full-name';
  world.source.addCommit(repository.repoKey, headSha, input.files, [headBranch]);
  const number = input.number ?? 184;
  const { pullRequest } = await upsertPullRequest({
    repository,
    number,
    title: input.title ?? 'Rename name to fullName',
    body: '',
    author: 'mara',
    htmlUrl: null,
    baseBranch: 'main',
    baseSha: input.baseSha ?? (repository.repoKey === WEB ? WEB_MAIN : BASE),
    headBranch,
    headSha,
    fromFork: input.fromFork ?? false,
    openedAt: new Date('2026-12-01T09:00:00Z'),
    eventAt: input.eventAt ?? new Date(),
  });
  return pullRequest;
}

export const analyse = (
  pull: Pick<IPullRequest, '_id' | 'headSha'>,
  trigger: 'webhook' | 'manual' | 'rerun' = 'manual',
): Promise<void> =>
  requestAnalysis({ pullRequestId: String(pull._id), headSha: pull.headSha, trigger });

export const reload = async (pull: Pick<IPullRequest, '_id'>): Promise<IPullRequest> =>
  (await PullRequest.findById(pull._id).lean<IPullRequest>())!;

// ── Time and the queue ─────────────────────────────────────────────────

/** Puts the clock of the rules forward, and the jobs that wait come closer by the same time. */
export async function passTime(ms: number): Promise<void> {
  ahead += ms;
  const waiting = await Job.find({ status: 'queued' }).select('runAt').lean<IJob[]>();
  if (waiting.length === 0) return;
  await Job.bulkWrite(
    waiting.map(({ _id, runAt }) => ({
      updateOne: {
        filter: { _id },
        update: { $set: { runAt: new Date(runAt.getTime() - ms) } },
      },
    })),
  );
}

/** Works through everything that is due now. Jobs that have to wait are left waiting. */
export const workDue = (): Promise<number> => drainJobs({ maxMs: 60_000 });

/** Works until nothing is left, and lets time pass whenever a job has to wait. */
export async function settle(maxPauses = 300): Promise<void> {
  for (let i = 0; i < maxPauses; i++) {
    await workDue();
    const next = await Job.findOne({ status: 'queued' }).sort({ runAt: 1 }).lean<IJob>();
    if (!next) return;
    await passTime(Math.max(1, next.runAt.getTime() - Date.now() + 1));
  }
  throw new Error('The queue does not come to rest');
}

/** Opens a pull request and waits for its result. */
export async function decide(world: World, input: PullInput): Promise<IPullRequest> {
  const pull = await pushPull(world, input);
  await analyse(pull);
  await settle();
  return reload(pull);
}
