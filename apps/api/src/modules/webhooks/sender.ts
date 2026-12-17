import type { Types } from 'mongoose';
import { getConfig } from '../../config/env';
import { Repository, type IRepository } from '../../db/models';
import { decryptSecret, randomToken, verifySha256Signature } from '../../lib/crypto';
import { unauthorized, type AppError } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { isForm, type PayloadRepository } from './payloads';

/**
 * Who sent this request?
 *
 * The same repository on GitHub can be connected by several organisations, and each has a webhook
 * and a secret of its own. So the question is not whether the signature is valid, but whose secret
 * made it: only those rows may be touched. Everything else in the request, such as the id of the
 * webhook or the name of the repository, is a hint that decides whose secrets are tried.
 */

export type ConnectedRepository = Omit<IRepository, 'config'>;

export interface SignedRequest {
  header(name: string): string | undefined;
  /** The exact bytes that were signed. */
  body: Buffer;
}

export interface Sender {
  /** Rows whose own secret made the signature. */
  repositories: ConnectedRepository[];
  /** The signature was made with GITHUB_WEBHOOK_SECRET, which all rows without an own secret use. */
  isServerSecret: boolean;
}

/** The secret is left out of queries by default, and the stored configuration is of no use here. */
const FIELDS = '+webhook.secretEnc -config';

/**
 * Trying a secret means hashing the whole body, and nobody has to sign in to make the server do
 * that. GitHub allows 20 webhooks for an event of a repository, so more rows than this are not real.
 */
const MAX_CANDIDATES = 100;

const UNREADABLE_SECRET =
  'The stored secret of the webhook cannot be decrypted, most likely because ENCRYPTION_KEY of the server has changed. Disconnect the repository and connect it again.';

/** The same answer for an unknown repository and a wrong signature, so nobody can find out which. */
export const refused = (): AppError =>
  unauthorized('This request is not signed with the secret of a connected repository');

export async function verifySender({ header, body }: SignedRequest): Promise<Sender> {
  const signature = header('x-hub-signature-256');
  if (!signature || !/^sha256=[0-9a-f]{64}$/.test(signature)) throw refused();
  const matches = (secret: string) => verifySha256Signature(secret, body, signature);

  const serverSecret = getConfig().GITHUB_WEBHOOK_SECRET;
  const isServerSecret = serverSecret ? matches(serverSecret) : false;
  const candidates = await findCandidates(header, body);
  const repositories: ConnectedRepository[] = [];
  for (const candidate of candidates) {
    const secret = await readSecret(candidate);
    if (secret !== null && matches(secret)) repositories.push(candidate);
  }
  // Without this, an unknown repository would be refused faster than a wrong signature.
  if (candidates.length === 0) matches(randomToken());
  if (!isServerSecret && repositories.length === 0) throw refused();
  return { repositories, isServerSecret };
}

/**
 * The rows this event is for. The payload can be trusted by now, but only as far as the sender's
 * own rows go: whoever knows the secret of one repository must not speak for another.
 */
export async function connectedRepositories(
  sender: Sender,
  repository: PayloadRepository,
): Promise<ConnectedRepository[]> {
  const own = sender.repositories.filter(({ githubRepoId, fullName }) =>
    githubRepoId === null
      ? fullName.toLowerCase() === repository.full_name.toLowerCase()
      : githubRepoId === repository.id,
  );
  if (!sender.isServerSecret) return own;
  const others = await Repository.find({
    provider: 'github',
    'webhook.secretEnc': null,
    $or: [{ githubRepoId: repository.id }, { githubRepoId: null, fullName: repository.full_name }],
  })
    .select(FIELDS)
    .lean<ConnectedRepository[]>();
  return [...own, ...others];
}

async function findCandidates(
  header: SignedRequest['header'],
  body: Buffer,
): Promise<ConnectedRepository[]> {
  const withSecret = { provider: 'github', 'webhook.secretEnc': { $ne: null } } as const;
  const hookId = hookIdOf(header);
  const claimed = claimedRepository(header, body);
  const [byHook, byRepository] = await Promise.all([
    hookId === null
      ? []
      : Repository.find({ ...withSecret, 'webhook.hookId': hookId })
          .select(FIELDS)
          .lean<ConnectedRepository[]>(),
    // The first event of a new webhook arrives before GitHub has told us its id.
    Repository.find({
      ...withSecret,
      $or: [
        { githubRepoId: { $in: claimed.ids } },
        { githubRepoId: null, fullName: { $in: claimed.names } },
      ],
    })
      .select(FIELDS)
      .limit(MAX_CANDIDATES)
      .lean<ConnectedRepository[]>(),
  ]);
  if (byRepository.length === MAX_CANDIDATES) {
    logger.warn({ repositoryIds: claimed.ids }, 'too many connections, not every secret was tried');
  }
  const unique = new Map([...byHook, ...byRepository].map((row) => [String(row._id), row]));
  return [...unique.values()];
}

/**
 * Which repository the request says it is about. The body has to be looked at for that, but it is
 * not parsed: until the signature is checked, it may come from anyone. Quotes inside of JSON strings
 * are escaped, so a text in the payload cannot be mistaken for this field.
 */
function claimedRepository(
  header: SignedRequest['header'],
  body: Buffer,
): { ids: number[]; names: string[] } {
  const isRepositoryHook = header('x-github-hook-installation-target-type') === 'repository';
  const target = isRepositoryHook ? toId(header('x-github-hook-installation-target-id')) : null;
  const text = isForm(header('content-type')) ? '' : body.toString('latin1');
  const start = text.search(/"repository"\s*:\s*\{/);
  const part = start < 0 ? '' : text.slice(start, start + 2_000);
  const id = toId(/"id"\s*:\s*(\d{1,16})/.exec(part)?.[1]);
  const name = /"full_name"\s*:\s*"([\w.-]{1,100}\/[\w.-]{1,100})"/.exec(part)?.[1];
  return {
    ids: [target, id].filter((value) => value !== null),
    names: name === undefined ? [] : [name],
  };
}

export const hookIdOf = (header: SignedRequest['header']): number | null =>
  toId(header('x-github-hook-id'));

function toId(text: string | undefined): number | null {
  const value = /^\d{1,16}$/.test(text ?? '') ? Number(text) : 0;
  return Number.isSafeInteger(value) && value > 0 ? value : null;
}

/** A secret that cannot be read is lost. The web app then shows why no event is accepted any more. */
async function readSecret({
  _id,
  organizationId,
  webhook,
}: {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  webhook: IRepository['webhook'];
}): Promise<string | null> {
  try {
    return decryptSecret(webhook.secretEnc ?? '');
  } catch {
    logger.error({ repositoryId: String(_id) }, 'stored webhook secret cannot be decrypted');
    await Repository.updateOne(
      { _id, organizationId, 'webhook.secretEnc': webhook.secretEnc },
      { $set: { 'webhook.status': 'error', 'webhook.lastError': UNREADABLE_SECRET } },
    );
    return null;
  }
}
