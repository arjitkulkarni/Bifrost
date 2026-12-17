import type { MemberDTO, OrganizationDTO, Role } from '@bifrost/shared';
import { WorkspaceError } from '../errors';
import { randomId } from '../ids';
import type { Change } from '../store';
import type { WorkspaceState } from '../types';
import { audit, iso, requireRole, requireText, type Context } from './common';

/** Changes to the organisation settings and its members. */

export interface OrganizationPatch {
  name?: string;
  aiEnabled?: boolean;
  aiModel?: string | null;
  dataRetentionDays?: number;
}

export function updateOrganization(
  state: WorkspaceState,
  patch: OrganizationPatch,
  ctx: Context,
): Change<OrganizationDTO> {
  requireRole(ctx.actor, 'admin', 'Changing organisation settings');
  const { name, ...settings } = patch;
  const days = settings.dataRetentionDays;
  if (days !== undefined && !(Number.isInteger(days) && days >= 7 && days <= 3_650)) {
    throw new WorkspaceError(
      'invalid',
      'Data retention must be a whole number of days from 7 to 3,650.',
    );
  }
  const defined = Object.fromEntries(Object.entries(settings).filter(([, v]) => v !== undefined));
  const organization: OrganizationDTO = {
    ...state.organization,
    ...(name !== undefined ? { name: requireText(name, 'The organisation name', 2, 100) } : {}),
    settings: { ...state.organization.settings, ...defined },
  };
  return {
    state: { ...state, organization },
    result: organization,
    audit: [audit(ctx, 'organization.updated', 'organization', organization.id, { ...patch })],
  };
}

const ASSIGNABLE: readonly Role[] = ['admin', 'reviewer', 'developer', 'viewer'];

function findMember(state: WorkspaceState, userId: string): MemberDTO {
  const member = state.members.find((m) => m.userId === userId);
  if (!member)
    throw new WorkspaceError('not_found', 'This person is not a member of the organisation.');
  return member;
}

function requireAssignable(role: Role): void {
  if (ASSIGNABLE.includes(role)) return;
  throw new WorkspaceError(
    'invalid',
    'The owner role cannot be assigned. Choose admin, reviewer, developer or viewer.',
  );
}

/** "ada.lovelace@example.com" -> "Ada Lovelace", until the person fills in their own name. */
const nameFromEmail = (email: string) =>
  email
    .split('@')[0]!
    .split(/[._-]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(' ') || email;

export function addMember(
  state: WorkspaceState,
  input: { email: string; role: Role; name?: string },
  ctx: Context,
): Change<MemberDTO> {
  requireRole(ctx.actor, 'admin', 'Adding a member');
  requireAssignable(input.role);
  const email = input.email.trim().toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    throw new WorkspaceError(
      'invalid',
      'Enter a complete email address, such as name@example.com.',
    );
  }
  if (state.members.some((m) => m.email === email))
    throw new WorkspaceError('conflict', `${email} is already a member.`);
  const member: MemberDTO = {
    userId: randomId(),
    name: input.name?.trim() || nameFromEmail(email),
    email,
    role: input.role,
    joinedAt: iso(ctx.now),
  };
  return {
    state: { ...state, members: [...state.members, member] },
    result: member,
    audit: [audit(ctx, 'member.added', 'member', member.userId, { email, role: member.role })],
  };
}

export function changeMemberRole(
  state: WorkspaceState,
  input: { userId: string; role: Role },
  ctx: Context,
): Change<MemberDTO> {
  requireRole(ctx.actor, 'admin', 'Changing a role');
  requireAssignable(input.role);
  const member = findMember(state, input.userId);
  if (member.role === 'owner')
    throw new WorkspaceError('conflict', 'The owner keeps the owner role.');
  const next = { ...member, role: input.role };
  return {
    state: { ...state, members: state.members.map((m) => (m.userId === next.userId ? next : m)) },
    result: next,
    audit: [
      audit(ctx, 'member.role_changed', 'member', member.userId, {
        email: member.email,
        from: member.role,
        to: next.role,
      }),
    ],
  };
}

export function removeMember(state: WorkspaceState, userId: string, ctx: Context): Change<void> {
  requireRole(ctx.actor, 'admin', 'Removing a member');
  const member = findMember(state, userId);
  if (member.role === 'owner') throw new WorkspaceError('conflict', 'The owner cannot be removed.');
  return {
    state: { ...state, members: state.members.filter((m) => m.userId !== userId) },
    result: undefined,
    audit: [
      audit(ctx, 'member.removed', 'member', userId, { email: member.email, role: member.role }),
    ],
  };
}
