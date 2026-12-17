import type { Types } from 'mongoose';
import type { ConnectRepositoryInput } from '@bifrost/shared';
import { getConfig } from '../../config/env';
import { providers } from '../../context';
import { Project, Repository, type IRepository } from '../../db/models';
import {
  badRequest,
  conflict,
  forbidden,
  isDuplicateKeyError,
  notFound,
  unprocessable,
} from '../../lib/errors';
import { inspectLocalRepository } from '../../providers/source/localRepository';
import type { ProjectRef } from '../graph/store';
import { getGithubToken } from '../integrations/access';
import { NO_GITHUB_TOKEN, githubStatus, toRequestError } from './repositoryErrors';
import { initialWebhook, installWebhook } from './webhookInstall';

/** Connecting a repository: look at it, store it, install the webhook. */

type Input<P extends ConnectRepositoryInput['provider']> = Extract<
  ConnectRepositoryInput,
  { provider: P }
>;

type NewRepository = Pick<
  IRepository,
  | 'provider'
  | 'fullName'
  | 'defaultBranch'
  | 'htmlUrl'
  | 'githubRepoId'
  | 'localPath'
  | 'webhook'
  | 'runner'
>;

const MAX_NAME = 200;

export function connectStored(
  ref: ProjectRef,
  input: ConnectRepositoryInput,
): Promise<IRepository> {
  // "." and ".." fit the pattern of the contract, but in an address they mean another resource.
  if (input.fullName.length > MAX_NAME || input.fullName.split('/').some((p) => /^\.+$/.test(p))) {
    throw badRequest('Give the repository as owner/name, for example acme/customer-api');
  }
  return input.provider === 'github' ? connectGitHub(ref, input) : connectLocal(ref, input);
}

async function connectGitHub(ref: ProjectRef, input: Input<'github'>): Promise<IRepository> {
  const token = await getGithubToken(ref.organizationId);
  if (!token) throw unprocessable(NO_GITHUB_TOKEN);
  const remote = await findOnGitHub(token, input.fullName);
  // GitHub also finds a repository by an earlier name or with other capitals. Its own spelling is
  // the one that webhooks and later requests use.
  const { fullName } = remote;
  await assertNotConnected(ref, { fullName, githubRepoId: remote.id, localPath: null });
  const { webhook, secret } = initialWebhook({
    fullName,
    isWanted: input.installWebhook,
    canAdmin: remote.canAdmin,
  });
  const repository = await store(ref, {
    provider: 'github',
    fullName,
    defaultBranch: remote.defaultBranch,
    htmlUrl: remote.htmlUrl,
    githubRepoId: remote.id,
    localPath: null,
    webhook,
    runner: { mode: 'github_actions', workflowFile: getConfig().RUNNER_WORKFLOW_FILE },
  });
  if (secret && !(await installWebhook(repository, token, secret))) {
    throw conflict(`${fullName} was disconnected again before its webhook was ready`);
  }
  return repository;
}

async function findOnGitHub(token: string, fullName: string) {
  const [owner = '', name = ''] = fullName.split('/');
  try {
    return await providers().github(token).getRepository(owner, name);
  } catch (err) {
    if (githubStatus(err) === 404) {
      throw unprocessable(
        `GitHub shows no repository ${fullName} to this token. Check the name, and that the token may read the repository.`,
      );
    }
    throw toRequestError({ fullName, defaultBranch: '' }, err);
  }
}

async function connectLocal(ref: ProjectRef, input: Input<'local'>): Promise<IRepository> {
  if (!getConfig().ALLOW_LOCAL_REPOS) {
    throw forbidden(
      'This server does not read folders on its own disk. Set ALLOW_LOCAL_REPOS=true to allow it (development only).',
    );
  }
  const { path, defaultBranch } = await inspectLocalRepository(input.localPath);
  const { fullName } = input;
  await assertNotConnected(ref, { fullName, githubRepoId: null, localPath: path });
  return store(ref, {
    provider: 'local',
    fullName,
    defaultBranch,
    htmlUrl: null,
    githubRepoId: null,
    localPath: path,
    webhook: {
      hookId: null,
      secretEnc: null,
      status: 'not_applicable',
      lastDeliveryAt: null,
      lastError: null,
    },
    runner: { mode: 'local', workflowFile: getConfig().RUNNER_WORKFLOW_FILE },
  });
}

/** One project knows a repository once, whatever name it is given. */
async function assertNotConnected(
  ref: ProjectRef,
  wanted: Pick<IRepository, 'fullName' | 'githubRepoId' | 'localPath'>,
): Promise<void> {
  const { fullName, githubRepoId, localPath } = wanted;
  const isSame = (name: string) => name.toLowerCase() === fullName.toLowerCase();
  const others = await Repository.find(ref)
    .select('fullName repoKey githubRepoId localPath')
    .lean<Pick<IRepository, 'fullName' | 'repoKey' | 'githubRepoId' | 'localPath'>[]>();
  for (const other of others) {
    if (isSame(other.fullName)) throw alreadyConnected(other.fullName);
    if (githubRepoId !== null && other.githubRepoId === githubRepoId) {
      throw conflict(
        `${fullName} is already connected to this project under its earlier name ${other.fullName}. Synchronise it to take over the new name.`,
      );
    }
    if (localPath !== null && other.localPath === localPath) {
      throw conflict(`This folder is already connected to this project as ${other.fullName}.`);
    }
    if (isSame(other.repoKey)) {
      throw conflict(
        `${other.fullName} was connected as ${other.repoKey} and the graph still uses that name for it. Disconnect it first, or connect this repository to another project.`,
      );
    }
  }
}

const alreadyConnected = (fullName: string) =>
  conflict(`${fullName} is already connected to this project.`);

async function store(ref: ProjectRef, repository: NewRepository): Promise<IRepository> {
  const { fullName } = repository;
  const [owner = '', name = ''] = fullName.split('/');
  const _id = await insert({ ...ref, ...repository, repoKey: fullName, owner, name });
  // A project that was deleted just now has been cleaned up without this row.
  if (!(await Project.exists({ _id: ref.projectId, organizationId: ref.organizationId }))) {
    await Repository.deleteOne({ _id, organizationId: ref.organizationId });
    throw notFound('Project');
  }
  const stored = await Repository.findOne({ _id, ...ref }).lean<IRepository>();
  if (!stored) throw conflict(`${fullName} was disconnected again while it was being connected`);
  return stored;
}

async function insert(
  row: NewRepository & ProjectRef & Pick<IRepository, 'repoKey' | 'owner' | 'name'>,
): Promise<Types.ObjectId> {
  try {
    return (await Repository.create(row))._id;
  } catch (err) {
    // Two requests for the same repository at the same time.
    throw isDuplicateKeyError(err) ? alreadyConnected(row.fullName) : err;
  }
}
