import type { Types } from 'mongoose';
import { canonicalJson, type IntegrationDTO } from '@bifrost/shared';
import { getConfig } from '../../config/env';
import { providers } from '../../context';
import { IntegrationConfig } from '../../db/models';
import { encryptSecret, last4 } from '../../lib/crypto';
import { AppError, conflict, isDuplicateKeyError, unprocessable } from '../../lib/errors';
import {
  UNREADABLE_TOKEN,
  findIntegration,
  readToken,
  serverToken,
  vercelSettings,
  type StoredIntegration,
  type VercelSettings,
} from './access';
import { PROVIDER_NAME, tokenStatus, type TokenProvider } from './status';
import { checkGithubToken, checkVercelAccess, type Verdict } from './verify';

/**
 * Connecting and disconnecting. A token is shown to its provider before it is stored, so a mistake
 * comes back to the person who made it and not to the next pull request. It is stored encrypted,
 * replaces the previous one in a single write and is deleted together with its connection.
 */

export interface Connection {
  id: string;
  account: string | null;
  integration: IntegrationDTO;
}

interface Who {
  organizationId: Types.ObjectId;
  userId: Types.ObjectId;
}

export async function connectGithub(who: Who, token: string): Promise<Connection> {
  assertToken('github', token);
  const account = accountOf('github', await checkGithubToken(token));
  return store('github', who, { ...sealed(token), accountLabel: account, settings: {} });
}

export async function connectVercel(
  who: Who,
  token: string,
  settings: VercelSettings,
): Promise<Connection> {
  assertToken('vercel', token);
  const account = accountOf('vercel', await checkVercelAccess({ token, ...settings }));
  return store('vercel', who, { ...sealed(token), accountLabel: account, settings });
}

/** A header cannot carry anything else, and the error about that would quote the whole token. */
function assertToken(provider: TokenProvider, token: string): void {
  if (/^[\x21-\x7e]+$/.test(token)) return;
  throw unprocessable(
    `This is not a ${PROVIDER_NAME[provider]} token, because it contains a space or a special character. Copy it again.`,
  );
}

function accountOf(provider: TokenProvider, verdict: Verdict): string | null {
  if (verdict.state === 'accepted') return verdict.account;
  if (verdict.state === 'refused') throw unprocessable(`${verdict.reason} Nothing was stored.`);
  throw new AppError(
    502,
    'upstream_error',
    `${PROVIDER_NAME[provider]} could not confirm the token, so nothing was stored. ${verdict.reason}`,
  );
}

const sealed = (token: string) => ({ tokenEnc: encryptSecret(token), tokenLast4: last4(token) });

/** `onlyIf` has to be true of a connection that exists already, otherwise nothing is written. */
async function store(
  provider: TokenProvider,
  { organizationId, userId }: Who,
  values: Pick<StoredIntegration, 'tokenEnc' | 'tokenLast4' | 'accountLabel' | 'settings'>,
  onlyIf: { tokenEnc?: null } = {},
): Promise<Connection> {
  const write = () =>
    IntegrationConfig.findOneAndUpdate(
      { organizationId, provider, ...onlyIf },
      {
        $set: {
          ...values,
          status: 'connected',
          lastError: null,
          connectedBy: userId,
          connectedAt: providers().now(),
        },
      },
      { upsert: true, returnDocument: 'after' },
    )
      .select('+tokenEnc')
      .lean();
  const onDuplicate = (next: () => ReturnType<typeof write>) => (err: unknown) => {
    if (isDuplicateKeyError(err)) return next();
    throw err;
  };
  // Two first connections at the same moment both want to insert. The second one then updates. If
  // that is refused too, there is a connection that does not fit the condition any more.
  const stored = await write()
    .catch(onDuplicate(write))
    .catch(
      onDuplicate(() => {
        throw changedMeanwhile();
      }),
    );
  return connection(provider, stored!);
}

const changedMeanwhile = () =>
  conflict('Someone else has just changed this connection. Load the page and try again.');

const connection = async (
  provider: TokenProvider,
  stored: StoredIntegration,
): Promise<Connection> => ({
  id: String(stored._id),
  account: stored.accountLabel,
  integration: await tokenStatus(provider, stored.organizationId, stored),
});

/**
 * Changes team and projects and leaves the token alone. Nobody can read a stored token back, so
 * without this a person would need a new one just to add a repository. The server's token has no
 * projects of its own either: which of them belong to this organisation is stored here.
 */
export async function changeVercelSettings(
  who: Who,
  settings: VercelSettings,
): Promise<Connection & { changed: string[] }> {
  const { organizationId } = who;
  const stored = await findIntegration(organizationId, 'vercel');
  const changed = changedKeys(vercelSettings(stored), settings);

  if (!stored?.tokenEnc) {
    const token = await serverToken('vercel', organizationId);
    if (!token) throw unprocessable('No Vercel token is stored yet. Send one to connect Vercel.');
    if (settings.teamId) {
      throw unprocessable(
        'The token of this server works with one fixed team. Leave the team out, or connect a token of your own.',
      );
    }
    const teamId = getConfig().VERCEL_TEAM_ID || null;
    accountOf('vercel', await checkVercelAccess({ token, teamId, projects: settings.projects }));
    const values = { tokenEnc: null, tokenLast4: null, accountLabel: null, settings };
    // Only as long as there is no token. If somebody connects one while Vercel is being asked, this
    // must not take it away again.
    return { ...(await store('vercel', who, values, { tokenEnc: null })), changed };
  }

  const token = await readToken(stored);
  if (token === null) throw unprocessable(UNREADABLE_TOKEN);
  const accountLabel = accountOf('vercel', await checkVercelAccess({ token, ...settings }));
  // Encrypted again, because a check of the old settings that is still under way recognises its
  // connection by the envelope and must not write its result over this one.
  const updated = await IntegrationConfig.findOneAndUpdate(
    { _id: stored._id, organizationId, tokenEnc: stored.tokenEnc },
    { $set: { ...sealed(token), settings, accountLabel, status: 'connected', lastError: null } },
    { returnDocument: 'after' },
  )
    .select('+tokenEnc')
    .lean();
  if (!updated) throw changedMeanwhile();
  return { ...(await connection('vercel', updated)), changed };
}

const changedKeys = (before: VercelSettings, after: VercelSettings): string[] =>
  (['teamId', 'projects'] as const).filter(
    (key) => canonicalJson(before[key]) !== canonicalJson(after[key]),
  );

/** Deletes the connection together with its encrypted token. */
export async function disconnect(
  organizationId: Types.ObjectId,
  provider: TokenProvider,
): Promise<Omit<Connection, 'integration'>> {
  const removed = await IntegrationConfig.findOneAndDelete({ organizationId, provider }).lean();
  if (!removed) {
    throw new AppError(
      404,
      'not_found',
      `This organisation has not connected ${PROVIDER_NAME[provider]}, so there is nothing to disconnect.`,
    );
  }
  return { id: String(removed._id), account: removed.accountLabel };
}
