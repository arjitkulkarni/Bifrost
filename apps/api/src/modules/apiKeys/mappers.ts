import type { ApiKeyDTO } from '@bifrost/shared';
import type { IApiKey } from '../../db/models';
import { iso } from '../../lib/validation';

/** Everything that may be known about a key. Its hash stays in the database. */
export const toApiKeyDTO = (key: Omit<IApiKey, 'keyHash'>): ApiKeyDTO => ({
  id: String(key._id),
  name: key.name,
  prefix: key.prefix,
  scopes: [...key.scopes],
  lastUsedAt: iso(key.lastUsedAt),
  expiresAt: iso(key.expiresAt),
  createdAt: key.createdAt.toISOString(),
});
