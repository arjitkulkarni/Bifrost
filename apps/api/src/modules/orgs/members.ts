import type { Types } from 'mongoose';
import { ROLE_RANK, type MemberDTO, type Role } from '@bifrost/shared';
import { ApiKey, Membership, Session, User, type IMembership } from '../../db/models';
import { AppError, conflict, forbidden, isDuplicateKeyError } from '../../lib/errors';
import { toMemberDTO } from './mappers';

/**
 * Members and their roles.
 *
 * Several people can manage members at the same time, and a rule that held when it was checked may
 * no longer hold when the change is written: an admin removes a developer while the owner makes that
 * developer an admin. Every change is therefore written on the condition that the member still has
 * the role the rules were checked against. If not, everything is read and checked again.
 */

export interface Actor {
  userId: Types.ObjectId;
  role: Role;
}

/** In the order in which people joined, so the list does not jump around when a role changes. */
export async function listMembers(organizationId: Types.ObjectId): Promise<MemberDTO[]> {
  const memberships = await Membership.find({ organizationId })
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  const users = await User.find({ _id: { $in: memberships.map((m) => m.userId) } })
    .select('name email')
    .lean();
  const byId = new Map(users.map((user) => [String(user._id), user]));
  return memberships.flatMap((membership) => {
    const user = byId.get(String(membership.userId));
    return user ? [toMemberDTO(membership, user)] : [];
  });
}

function assertMayGive(role: Role, actor: Pick<Actor, 'role'>): void {
  if (role === 'admin' && actor.role !== 'owner') {
    throw forbidden('Only the owner can make someone an admin.');
  }
}

export async function addMember(
  organizationId: Types.ObjectId,
  actor: Actor,
  input: { email: string; role: Role },
): Promise<MemberDTO> {
  assertMayGive(input.role, actor);
  const user = await User.findOne({ email: input.email }).select('name email').lean();
  if (!user) {
    throw new AppError(
      404,
      'not_found',
      `Nobody is registered with ${input.email}. The person has to register first and can be added after that.`,
    );
  }
  try {
    const membership = await Membership.create({
      organizationId,
      userId: user._id,
      role: input.role,
    });
    return toMemberDTO(membership, user);
  } catch (err) {
    if (isDuplicateKeyError(err)) throw conflict(`${input.email} is already a member.`);
    throw err;
  }
}

/** How often a change is tried again because someone else changed the same member in between. */
const MAX_ATTEMPTS = 10;

/**
 * Reads the member and the acting person, lets `change` check the rules and write, and starts again
 * when `change` returns null because the member was no longer as it had been read.
 */
async function withMember<T>(
  organizationId: Types.ObjectId,
  actorId: Types.ObjectId,
  userId: Types.ObjectId,
  change: (member: IMembership, actor: Actor) => Promise<T | null>,
): Promise<T> {
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    const [member, own] = await Promise.all([
      Membership.findOne({ organizationId, userId }).lean(),
      Membership.findOne({ organizationId, userId: actorId }).lean(),
    ]);
    if (!own || ROLE_RANK[own.role] < ROLE_RANK.admin) {
      throw forbidden('Your own role has just been changed, so you can no longer manage members.');
    }
    if (!member) {
      throw new AppError(404, 'not_found', 'This person is not a member of the organisation.');
    }
    const result = await change(member, { userId: actorId, role: own.role });
    if (result !== null) return result;
  }
  throw conflict(
    'Someone else keeps changing this member at the same time. Try again in a moment.',
  );
}

/** The member exactly as the rules saw it. A write with this filter misses a changed one. */
const unchanged = ({ _id, organizationId, role }: IMembership) => ({ _id, organizationId, role });

export interface RoleChange {
  member: MemberDTO;
  from: Role;
  to: Role;
}

export function changeRole(
  organizationId: Types.ObjectId,
  actorId: Types.ObjectId,
  userId: Types.ObjectId,
  role: Role,
): Promise<RoleChange> {
  return withMember(organizationId, actorId, userId, async (member, actor) => {
    if (member.role === 'owner') throw conflict('The owner keeps the owner role.');
    if (member.userId.equals(actor.userId)) throw forbidden('Nobody can change their own role.');
    if (member.role === 'admin' && actor.role !== 'owner') {
      throw forbidden('Only the owner can change the role of an admin.');
    }
    assertMayGive(role, actor);
    const updated = await Membership.findOneAndUpdate(
      unchanged(member),
      { $set: { role } },
      { returnDocument: 'after' },
    ).lean();
    if (!updated) return null;
    return { member: toMemberDTO(updated, await userOf(updated)), from: member.role, to: role };
  });
}

export interface RemovedMember {
  email: string;
  role: Role;
  /** Keys the person created and therefore may still know. They go on working. */
  activeApiKeys: string[];
}

/**
 * Ends a membership. Access ends with it, because the membership is read for every request. People
 * may also leave on their own; only the owner has to stay.
 */
export async function removeMember(
  organizationId: Types.ObjectId,
  actorId: Types.ObjectId,
  userId: Types.ObjectId,
): Promise<RemovedMember> {
  const removed = await withMember(organizationId, actorId, userId, async (member, actor) => {
    if (member.role === 'owner') throw conflict('The owner cannot be removed.');
    const leaving = member.userId.equals(actor.userId);
    if (member.role === 'admin' && actor.role !== 'owner' && !leaving) {
      throw forbidden('Only the owner can remove another admin.');
    }
    return Membership.findOneAndDelete(unchanged(member)).lean();
  });
  // Deleted and not marked as revoked: the refresh route takes a revoked token for a stolen one and
  // would report a break-in when the browser of the removed person renews its session.
  await Session.deleteMany({ organizationId, userId, rotatedAt: null, revokedAt: null });
  // Automations depend on API keys, so they belong to the organisation and stay. Whoever reads the
  // log has to be able to see which ones the person still knows.
  const keys = await ApiKey.find({ organizationId, createdBy: userId, revokedAt: null })
    .select('prefix')
    .lean();
  return {
    email: (await userOf(removed)).email,
    role: removed.role,
    activeApiKeys: keys.map((key) => key.prefix),
  };
}

async function userOf(membership: Pick<IMembership, 'userId'>) {
  const user = await User.findById(membership.userId).select('name email').lean();
  return user ?? { name: 'Deleted account', email: 'unknown' };
}
