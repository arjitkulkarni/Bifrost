import type { MemberDTO, OrganizationDTO } from '@bifrost/shared';
import type { IMembership, IOrganization, IUser } from '../../db/models';

export const toOrganizationDTO = (
  organization: Pick<IOrganization, '_id' | 'name' | 'slug' | 'settings' | 'createdAt'>,
): OrganizationDTO => ({
  id: String(organization._id),
  name: organization.name,
  slug: organization.slug,
  settings: {
    aiEnabled: organization.settings.aiEnabled,
    aiModel: organization.settings.aiModel,
    dataRetentionDays: organization.settings.dataRetentionDays,
  },
  createdAt: organization.createdAt.toISOString(),
});

export const toMemberDTO = (
  membership: Pick<IMembership, 'userId' | 'role' | 'createdAt'>,
  user: Pick<IUser, 'name' | 'email'>,
): MemberDTO => ({
  userId: String(membership.userId),
  name: user.name,
  email: user.email,
  role: membership.role,
  joinedAt: membership.createdAt.toISOString(),
});
