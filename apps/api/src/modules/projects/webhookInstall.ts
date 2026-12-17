import { BlockList, isIP } from 'node:net';
import type { Types } from 'mongoose';
import { getConfig } from '../../config/env';
import { providers } from '../../context';
import { Repository, type IRepository } from '../../db/models';
import { encryptSecret, randomToken } from '../../lib/crypto';
import { logger } from '../../lib/logger';
import { externalText, githubStatus } from './repositoryErrors';

/**
 * Webhooks on GitHub. They are the only way to hear about pull requests, so a repository without
 * one is still connected, but says what is missing and what to do about it.
 */

const EVENTS = ['pull_request', 'push', 'workflow_run', 'deployment_status'];
const AGAIN = 'disconnect the repository and connect it again';

type Webhook = IRepository['webhook'];

const PRIVATE = new BlockList();
for (const [net, prefix] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.168.0.0', 16],
] as const) {
  PRIVATE.addSubnet(net, prefix, 'ipv4');
}
PRIVATE.addSubnet('::', 127, 'ipv6');
PRIVATE.addSubnet('fc00::', 7, 'ipv6');
PRIVATE.addSubnet('fe80::', 10, 'ipv6');

/** Whether GitHub can have a chance to reach this address. It cannot reach a developer's machine. */
export function isPublicAddress(address: string): boolean {
  const host = new URL(address).hostname.replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const version = isIP(host);
  if (version !== 0) return !PRIVATE.check(host, version === 4 ? 'ipv4' : 'ipv6');
  return host.includes('.') && !/\.(?:localhost|local|internal|lan)$/.test(host);
}

/**
 * The address GitHub sends events to. GitHub wants each webhook of a repository to have its own
 * configuration, and the same repository can be connected to several projects or organisations, each
 * with its own secret. The id makes the address unique; nothing relies on it, because the sender of
 * a request chooses its address.
 */
const webhookUrl = (repositoryId: Types.ObjectId) =>
  `${getConfig().PUBLIC_API_URL.replace(/\/+$/, '')}/api/v1/webhooks/github?repository=${String(repositoryId)}`;

const without = (status: 'missing' | 'error', lastError: string): Webhook => ({
  hookId: null,
  secretEnc: null,
  status,
  lastDeliveryAt: null,
  lastError,
});

/**
 * What a new repository starts with. When a webhook can be installed, its secret is stored first:
 * GitHub sends a ping at once, and that has to be verifiable.
 */
export function initialWebhook(input: { fullName: string; isWanted: boolean; canAdmin: boolean }): {
  webhook: Webhook;
  secret: string | null;
} {
  const { PUBLIC_API_URL } = getConfig();
  if (!input.isWanted) {
    const reason = `No webhook was requested, so pull requests are only analysed when someone starts it. To change that, ${AGAIN} with a webhook.`;
    return { webhook: without('missing', reason), secret: null };
  }
  if (!isPublicAddress(PUBLIC_API_URL)) {
    const reason = `GitHub cannot reach this server at ${PUBLIC_API_URL}. Set PUBLIC_API_URL to its public address, then ${AGAIN}. Until then, start each analysis by hand.`;
    return { webhook: without('missing', reason), secret: null };
  }
  if (!input.canAdmin) {
    const reason = `The GitHub account is not an administrator of ${input.fullName}, so it cannot install a webhook. Give it admin access, then ${AGAIN}. Until then, start each analysis by hand.`;
    return { webhook: without('error', reason), secret: null };
  }
  const secret = randomToken(32);
  const unfinished = `The installation of the webhook did not finish. Please ${AGAIN}.`;
  return { webhook: { ...without('error', unfinished), secretEnc: encryptSecret(secret) }, secret };
}

/** Installs the webhook and stores the outcome. False when the repository was removed meanwhile. */
export async function installWebhook(
  repository: Pick<IRepository, '_id' | 'organizationId' | 'owner' | 'name' | 'fullName'>,
  token: string,
  secret: string,
): Promise<boolean> {
  const { _id, organizationId, owner, name, fullName } = repository;
  const github = providers().github(token);
  const store = async (webhook: Partial<Webhook>) => {
    const $set = Object.fromEntries(
      Object.entries(webhook).map(([key, value]) => [`webhook.${key}`, value]),
    );
    return (await Repository.updateOne({ _id, organizationId }, { $set })).matchedCount === 1;
  };
  let hookId: number;
  try {
    const input = { url: webhookUrl(_id), secret, events: EVENTS };
    hookId = (await github.createWebhook(owner, name, input)).hookId;
  } catch (err) {
    const reason = explainInstallation(fullName, err);
    logger.warn({ repositoryId: String(_id), reason }, 'webhook could not be installed');
    // Without an own secret, a webhook that someone adds by hand is checked with the server's.
    return store({ status: 'error', lastError: reason, secretEnc: null });
  }
  if (await store({ hookId, status: 'active', lastError: null })) return true;
  await github.deleteWebhook(owner, name, hookId).catch(() => undefined);
  return false;
}

function explainInstallation(fullName: string, err: unknown): string {
  switch (githubStatus(err)) {
    case 403:
    case 404:
      return `GitHub did not allow a webhook on ${fullName}. The token needs the right to administer webhooks. Change it, then ${AGAIN}.`;
    case 422:
      return `GitHub refused the webhook for ${fullName}: ${externalText(err)}. Correct it, then ${AGAIN}.`;
    default:
      return `The webhook for ${fullName} could not be installed: ${externalText(err)}. To try again, ${AGAIN}.`;
  }
}
