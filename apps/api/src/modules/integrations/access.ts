import type { Types } from 'mongoose';
import { IntegrationConfig, Organization, type IIntegrationConfig } from '../../db/models';
import { getConfig } from '../../config/env';
import { decryptSecret } from '../../lib/crypto';
import { logger } from '../../lib/logger';

/**
 * The credentials that may be used on behalf of an organisation.
 *
 * A token the organisation connected itself always wins, and if it does not work, that is an error
 * to show and not a reason to take another one. Only an organisation without a token of its own can
 * fall back to the server's. Tokens are decrypted for a single operation and never logged or kept.
 */

/**
 * GITHUB_TOKEN and VERCEL_TOKEN belong to the operator. Anyone can register an organisation, so in
 * production only the ones the operator listed may use them. Otherwise every visitor could read the
 * operator's private repositories.
 */
export async function mayUseServerTokens(
  organizationId: Types.ObjectId | string,
): Promise<boolean> {
  const { isProduction, SERVER_TOKEN_ORGS } = getConfig();
  if (!isProduction) return true;
  const listed = SERVER_TOKEN_ORGS.split(',').map((slug) => slug.trim().toLowerCase());
  if (listed.includes('*')) return true;
  return Boolean(await Organization.exists({ _id: organizationId, slug: { $in: listed } }));
}

/** The server's token for a provider, if there is one and this organisation may use it. */
export async function serverToken(
  provider: 'github' | 'vercel',
  organizationId: Types.ObjectId | string,
): Promise<string | null> {
  const { GITHUB_TOKEN, VERCEL_TOKEN } = getConfig();
  const token = provider === 'github' ? GITHUB_TOKEN : VERCEL_TOKEN;
  return token && (await mayUseServerTokens(organizationId)) ? token : null;
}

export type StoredIntegration = IIntegrationConfig;

export const findIntegration = (
  organizationId: Types.ObjectId | string,
  provider: 'github' | 'vercel',
) => IntegrationConfig.findOne({ organizationId, provider }).select('+tokenEnc').lean();

export const UNREADABLE_TOKEN =
  'The stored token cannot be decrypted, most likely because ENCRYPTION_KEY of the server has changed. Connect the token again.';

/**
 * Decrypts the token of a connection. One that cannot be decrypted is lost, so the connection is
 * marked as broken and the callers treat it like a missing token.
 */
export async function readToken(stored: StoredIntegration): Promise<string | null> {
  if (!stored.tokenEnc) return null;
  try {
    return decryptSecret(stored.tokenEnc);
  } catch {
    logger.error({ integrationId: String(stored._id) }, 'stored token cannot be decrypted');
    await IntegrationConfig.updateOne(
      { _id: stored._id, organizationId: stored.organizationId, tokenEnc: stored.tokenEnc },
      { $set: { status: 'error', lastError: UNREADABLE_TOKEN } },
    );
    return null;
  }
}

export async function getGithubToken(
  organizationId: Types.ObjectId | string,
): Promise<string | null> {
  const stored = await findIntegration(organizationId, 'github');
  return stored?.tokenEnc ? readToken(stored) : serverToken('github', organizationId);
}

/** What is stored next to a Vercel token. A type and not an interface, so it fits a plain record. */
export type VercelSettings = {
  teamId: string | null;
  /** repoKey → Vercel project id. */
  projects: Record<string, string>;
};

export interface VercelAccess extends VercelSettings {
  token: string;
}

export function vercelSettings(stored: Pick<StoredIntegration, 'settings'> | null): VercelSettings {
  const { teamId, projects } = (stored?.settings ?? {}) as Partial<VercelSettings>;
  return { teamId: teamId || null, projects: projects ?? {} };
}

/**
 * A team belongs to a token: the server's token is used with VERCEL_TEAM_ID and a token of the
 * organisation with the team that was entered next to it. Mixing the two would ask for projects in
 * a team that the token cannot see.
 */
export async function getVercelAccess(
  organizationId: Types.ObjectId | string,
): Promise<VercelAccess | null> {
  const stored = await findIntegration(organizationId, 'vercel');
  const settings = vercelSettings(stored);
  if (stored?.tokenEnc) {
    const token = await readToken(stored);
    return token === null ? null : { token, ...settings };
  }
  const token = await serverToken('vercel', organizationId);
  return token === null
    ? null
    : { token, teamId: getConfig().VERCEL_TEAM_ID || null, projects: settings.projects };
}
