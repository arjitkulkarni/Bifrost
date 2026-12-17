import type { Types } from 'mongoose';
import type { z } from 'zod';
import type { ApiKeyDTO, CreatedSecretDTO, createApiKeySchema } from '@bifrost/shared';
import { providers } from '../../context';
import { ApiKey } from '../../db/models';
import { randomToken, sha256Hex } from '../../lib/crypto';
import { notFound } from '../../lib/errors';
import { API_KEY_PREFIX } from '../../middleware/auth';
import { toApiKeyDTO } from './mappers';

/**
 * API keys for automations. A key is shown once, when it is created. Only its hash is stored, so
 * neither a reader of the database nor this server can find out what it was. The hash is a plain
 * SHA-256, which is enough because a key is 256 random bits and not something a person made up.
 */

const DAY_MS = 24 * 3600_000;
/** Enough to recognise a key in a list and in the log, and far too little to guess the rest. */
const SHOWN_CHARACTERS = 12;

/**
 * Keys that were not revoked, oldest first. An expired key no longer opens anything but stays in
 * the list, because "it has expired" is the answer somebody is looking for when a job fails.
 */
export async function listApiKeys(organizationId: Types.ObjectId): Promise<ApiKeyDTO[]> {
  const keys = await ApiKey.find({ organizationId, revokedAt: null })
    .sort({ createdAt: 1, _id: 1 })
    .select('-keyHash')
    .lean();
  return keys.map(toApiKeyDTO);
}

export async function createApiKey(
  organizationId: Types.ObjectId,
  createdBy: Types.ObjectId,
  input: z.infer<typeof createApiKeySchema>,
): Promise<CreatedSecretDTO<ApiKeyDTO>> {
  const secret = API_KEY_PREFIX + randomToken(32);
  const { expiresInDays } = input;
  const key = await ApiKey.create({
    organizationId,
    createdBy,
    name: input.name,
    prefix: secret.slice(0, SHOWN_CHARACTERS),
    keyHash: sha256Hex(secret),
    scopes: [...new Set(input.scopes)],
    expiresAt: expiresInDays
      ? new Date(providers().now().getTime() + expiresInDays * DAY_MS)
      : null,
  });
  return { resource: toApiKeyDTO(key), secret };
}

/** Every request looks its key up, so a revoked one stops working with the next request. */
export async function revokeApiKey(
  organizationId: Types.ObjectId,
  id: Types.ObjectId,
): Promise<{ name: string; prefix: string }> {
  // The condition makes sure that two people who revoke the same key leave one entry in the log.
  const key = await ApiKey.findOneAndUpdate(
    { _id: id, organizationId, revokedAt: null },
    { $set: { revokedAt: providers().now() } },
  )
    .select('name prefix')
    .lean();
  if (!key) throw notFound('API key');
  return { name: key.name, prefix: key.prefix };
}
