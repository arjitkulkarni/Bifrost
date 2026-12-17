import type { Types } from 'mongoose';
import type { z } from 'zod';
import type { OrganizationDTO, updateOrgSettingsSchema } from '@bifrost/shared';
import { Organization } from '../../db/models';
import { notFound } from '../../lib/errors';
import { toOrganizationDTO } from './mappers';

export type OrganizationPatch = z.infer<typeof updateOrgSettingsSchema>;

export async function getOrganization(organizationId: Types.ObjectId): Promise<OrganizationDTO> {
  const organization = await Organization.findById(organizationId);
  if (!organization) throw notFound('Organisation');
  return toOrganizationDTO(organization);
}

export interface UpdatedOrganization {
  organization: OrganizationDTO;
  /** What really changed, with the new values. Empty when everything was like that already. */
  changed: Record<string, unknown>;
}

/**
 * Writes only the fields that were sent, so two admins who change different settings at the same
 * time do not undo each other's work. The slug stays when the name changes: links use it, and the
 * operator's list of organisations with access to the server's tokens names it.
 */
export async function updateOrganization(
  organizationId: Types.ObjectId,
  { name, ...settings }: OrganizationPatch,
): Promise<UpdatedOrganization> {
  const wanted = Object.entries({ name, ...settings }).filter(([, value]) => value !== undefined);
  if (!wanted.length) return { organization: await getOrganization(organizationId), changed: {} };

  const before = await Organization.findByIdAndUpdate(
    organizationId,
    { $set: Object.fromEntries(wanted.map(([key, value]) => [pathOf(key), value])) },
    { returnDocument: 'before', runValidators: true },
  );
  if (!before) throw notFound('Organisation');

  const changed = wanted.filter(([key, value]) => before.get(pathOf(key)) !== value);
  for (const [key, value] of changed) before.set(pathOf(key), value);
  return { organization: toOrganizationDTO(before), changed: Object.fromEntries(changed) };
}

const pathOf = (key: string) => (key === 'name' ? key : `settings.${key}`);
