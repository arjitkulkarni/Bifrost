import type { Types } from 'mongoose';
import type { IntegrationDTO } from '@bifrost/shared';
import { getConfig } from '../../config/env';
import { providers } from '../../context';
import { AiAnalysis, IntegrationConfig, Organization } from '../../db/models';
import { sha256Hex } from '../../lib/crypto';
import { iso } from '../../lib/validation';
import { redact } from '../ai/redact';
import {
  UNREADABLE_TOKEN,
  readToken,
  serverToken,
  vercelSettings,
  type StoredIntegration,
} from './access';
import { CHECK_HOLDS_MS, askAgain, type Checked } from './recheck';
import { checkGithubToken, checkVercelAccess, type Verdict } from './verify';

/**
 * What the settings page shows about GitHub, Vercel and xAI.
 *
 * A token can stop working at any time: it expires, somebody revokes it, a person leaves a team.
 * Saying "connected" because it worked once would be a guess, so a check that is older than a few
 * minutes is repeated when somebody looks. `details` always has `checkedAt` (the last clear
 * answer), `error` (what is wrong and what to do, set when the status is `error`) and `notes`.
 */
export async function listIntegrations(organizationId: Types.ObjectId): Promise<IntegrationDTO[]> {
  const stored = await IntegrationConfig.find({ organizationId }).select('+tokenEnc').lean();
  const of = (provider: TokenProvider) => stored.find((s) => s.provider === provider) ?? null;
  return Promise.all([
    tokenStatus('github', organizationId, of('github')),
    tokenStatus('vercel', organizationId, of('vercel')),
    xaiStatus(organizationId),
  ]);
}

export type TokenProvider = 'github' | 'vercel';
export const PROVIDER_NAME = { github: 'GitHub', vercel: 'Vercel' } as const;

export async function tokenStatus(
  provider: TokenProvider,
  organizationId: Types.ObjectId,
  stored: StoredIntegration | null,
): Promise<IntegrationDTO> {
  if (stored?.tokenEnc) return ownToken(provider, stored);
  const token = await serverToken(provider, organizationId);
  if (token) return operatorToken(provider, token, stored);
  return describe(provider, stored, { status: 'not_connected' });
}

interface Known {
  status: IntegrationDTO['status'];
  checkedAt?: Date | null;
  error?: string | null;
  notes?: string[];
}

/** Everything about a connection that may leave the server. The stored document never does. */
function describe(
  provider: TokenProvider,
  stored: StoredIntegration | null,
  { status, checkedAt = null, error = null, notes = [] }: Known,
): IntegrationDTO {
  const own = stored?.tokenEnc ? stored : null;
  const { teamId, projects } = vercelSettings(stored);
  return {
    provider,
    status,
    accountLabel: own?.accountLabel ?? null,
    tokenLast4: own?.tokenLast4 ?? null,
    connectedAt: iso(own?.connectedAt),
    details: {
      checkedAt: iso(checkedAt),
      error,
      notes,
      ...(provider === 'vercel' ? { teamId, projects } : {}),
    },
  };
}

/** A token that the organisation connected itself. */
async function ownToken(
  provider: TokenProvider,
  stored: StoredIntegration,
): Promise<IntegrationDTO> {
  // Connecting and every later check write the document, so this is the time of the last answer.
  const checkedAt = stored.updatedAt;
  const age = Math.abs(providers().now().getTime() - checkedAt.getTime());
  const checked =
    age < CHECK_HOLDS_MS
      ? null
      : await askAgain(stored.tokenEnc!, () => checkStored(provider, stored));

  if (checked && checked.verdict.state !== 'unclear') {
    const { verdict, at } = checked;
    const account = verdict.state === 'accepted' ? verdict.account : stored.accountLabel;
    return describe(
      provider,
      { ...stored, accountLabel: account },
      {
        status: verdict.state === 'accepted' ? 'connected' : 'error',
        error: verdict.state === 'refused' ? verdict.reason : null,
        checkedAt: at,
      },
    );
  }
  return describe(provider, stored, {
    status: stored.status,
    error: stored.status === 'error' ? stored.lastError : null,
    checkedAt,
    notes: age < CHECK_HOLDS_MS ? [] : [unansweredNote(provider, checked)],
  });
}

async function checkStored(provider: TokenProvider, stored: StoredIntegration): Promise<Verdict> {
  const token = await readToken(stored);
  if (token === null) return { state: 'refused', reason: UNREADABLE_TOKEN };
  const verdict = await ask(provider, token, stored);
  if (verdict.state === 'unclear') return verdict;
  // The envelope is different for every stored token, so an answer about an old one changes nothing.
  await IntegrationConfig.updateOne(
    { _id: stored._id, organizationId: stored.organizationId, tokenEnc: stored.tokenEnc },
    {
      $set:
        verdict.state === 'accepted'
          ? { status: 'connected', lastError: null, accountLabel: verdict.account }
          : { status: 'error', lastError: verdict.reason },
    },
  );
  return verdict;
}

const ask = (provider: TokenProvider, token: string, stored: StoredIntegration | null) =>
  provider === 'github'
    ? checkGithubToken(token)
    : checkVercelAccess({ token, ...vercelSettings(stored) });

const unansweredNote = (provider: TokenProvider, checked: Checked | null) =>
  checked?.verdict.state === 'unclear'
    ? `${PROVIDER_NAME[provider]} could not confirm the token just now, so this is the result of the last check. ${checked.verdict.reason}`
    : `${PROVIDER_NAME[provider]} has not answered yet, so this is the result of the last check. Load the page again in a moment.`;

/** The token of the server, for an organisation that may use it and has none of its own. */
async function operatorToken(
  provider: TokenProvider,
  token: string,
  stored: StoredIntegration | null,
): Promise<IntegrationDTO> {
  const name = PROVIDER_NAME[provider];
  const teamId = getConfig().VERCEL_TEAM_ID || null;
  const { projects } = vercelSettings(stored);
  const checked = await askAgain(
    sha256Hex(JSON.stringify([provider, token, teamId, projects])),
    () =>
      provider === 'github'
        ? checkGithubToken(token)
        : checkVercelAccess({ token, teamId, projects }),
  );
  const refused = checked?.verdict.state === 'refused' ? checked.verdict.reason : null;
  const confirmed = checked?.verdict.state === 'accepted';
  return describe(provider, stored, {
    status: refused ? 'error' : 'env',
    checkedAt: refused || confirmed ? checked!.at : null,
    error: refused && `The ${name} token of this server does not work. ${refused}`,
    notes: [
      `No token of this organisation is stored. The one that the operator of this server set is used.`,
      ...(refused || confirmed ? [] : [`${name} has not confirmed yet that it works.`]),
    ],
  });
}

/**
 * The key for xAI exists only on the server. Trying it out would cost money on every look, so the
 * result of the latest explanation is shown instead: if xAI refuses the key, the reason is there.
 */
async function xaiStatus(organizationId: Types.ObjectId): Promise<IntegrationDTO> {
  const { XAI_MODEL, AI_DAILY_LIMIT_PER_ORG } = getConfig();
  const [organization, latest] = await Promise.all([
    Organization.findById(organizationId).select('settings').lean(),
    AiAnalysis.findOne({ organizationId })
      .sort({ createdAt: -1 })
      .select('source model error createdAt')
      .lean(),
  ]);
  const configured = providers().ai().isConfigured();
  const enabled = organization?.settings?.aiEnabled ?? true;
  return {
    provider: 'xai',
    status: configured ? 'env' : 'not_connected',
    accountLabel: null,
    tokenLast4: null,
    connectedAt: null,
    details: {
      checkedAt: null,
      error: null,
      notes: xaiNotes(configured, enabled),
      model: organization?.settings?.aiModel ?? XAI_MODEL,
      enabled,
      dailyLimit: AI_DAILY_LIMIT_PER_ORG,
      lastExplanation: latest && {
        at: latest.createdAt.toISOString(),
        source: latest.source,
        model: latest.model,
        error: latest.error && redact(latest.error).slice(0, 300),
      },
    },
  };
}

function xaiNotes(configured: boolean, enabled: boolean): string[] {
  if (!configured) {
    return [
      'XAI_API_KEY is not set on this server, so explanations are built from the evidence by fixed rules.',
    ];
  }
  return [
    'The key is set on this server and is not tried out here. If xAI refuses it, the last explanation says so.',
    ...(enabled
      ? []
      : ['Explanations by the model are switched off in the organisation settings.']),
  ];
}
