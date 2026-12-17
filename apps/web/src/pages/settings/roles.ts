import type { MemberDTO, Role } from '@bifrost/shared';
import { hasRole, type Actor } from '@/data/hooks';

/** Lowest first: every role can do what the ones before it can. */
export const ROLE_ORDER: readonly Role[] = ['viewer', 'developer', 'reviewer', 'admin', 'owner'];

export const ROLE_LABEL: Record<Role, string> = {
  viewer: 'Viewer',
  developer: 'Developer',
  reviewer: 'Reviewer',
  admin: 'Admin',
  owner: 'Owner',
};

export const ROLE_SUMMARY: Record<Role, string> = {
  viewer: 'Reads the reports and changes nothing.',
  developer: 'Has changes analysed and runs their checks again.',
  reviewer: 'Approves or blocks changes and records how releases went.',
  admin: 'Overrides decisions and looks after projects, settings and members.',
  owner: 'Does what an admin does and appoints the admins. Nobody can take this role away.',
};

export const roleAllows = (role: Role, from: Role) =>
  ROLE_ORDER.indexOf(role) >= ROLE_ORDER.indexOf(from);

// ── what a role may do ──

export interface Capability {
  label: string;
  /** The lowest role that may do it. */
  from: Role;
}

/** Enforced by the API. roles.test.ts compares this with the routes of apps/api. */
export const LIVE_CAPABILITIES: readonly Capability[] = [
  { label: 'See projects, pull requests, releases and analytics', from: 'viewer' },
  { label: 'See members, connections and the organisation settings', from: 'viewer' },
  { label: 'Have a change analysed and run its checks again', from: 'developer' },
  { label: 'Read a repository again and rebuild the dependency graph', from: 'developer' },
  { label: 'Have an explanation written again', from: 'developer' },
  { label: 'Approve, block or request changes', from: 'reviewer' },
  { label: 'Record how a release went', from: 'reviewer' },
  { label: 'Approve against a Blocked or Incomplete decision', from: 'admin' },
  { label: 'Change projects, repositories, components and the risk policy', from: 'admin' },
  { label: 'Change the organisation settings, GitHub and Vercel', from: 'admin' },
  { label: 'Add members, change their role and remove them', from: 'admin' },
  { label: 'Manage webhooks and API keys', from: 'admin' },
  { label: 'Read the audit log and the state of background work', from: 'admin' },
  { label: 'Make someone an admin, change or remove an admin', from: 'owner' },
  { label: 'Delete a project', from: 'owner' },
];

/**
 * Enforced by the sample workspace. Each line matches a requireRole call in src/data/actions;
 * roles.test.ts checks them against the real actions.
 */
export const SAMPLE_CAPABILITIES: readonly Capability[] = [
  { label: 'See projects, pull requests, releases and the audit log', from: 'viewer' },
  { label: 'Run validation again and push a prepared fix', from: 'developer' },
  { label: 'Record the outcome of a release', from: 'reviewer' },
  { label: 'Approve, block or request changes', from: 'reviewer' },
  { label: 'Set the result of a check by hand', from: 'reviewer' },
  { label: 'Approve against a Blocked or Incomplete decision', from: 'admin' },
  { label: 'Change the risk policy, projects and components', from: 'admin' },
  { label: 'Manage members, webhooks and API keys', from: 'admin' },
  { label: 'Change the organisation settings', from: 'admin' },
  { label: 'Cannot be removed or given another role', from: 'owner' },
];

// ── who may change whom ──

/** Only the owner makes admins. Nobody is made an owner. Most powerful first. */
export const rolesToGive = (actor: Actor): Array<{ value: Role; label: string }> =>
  (actor.role === 'owner'
    ? (['admin', 'reviewer', 'developer', 'viewer'] as const)
    : (['reviewer', 'developer', 'viewer'] as const)
  ).map((role) => ({ value: role, label: ROLE_LABEL[role] }));

export interface MemberRights {
  /** Whether the role can be changed and the person removed. */
  change: boolean;
  /** The own membership of an admin. Nobody changes their own role, but an admin can leave. */
  leave: boolean;
}

/** What the acting person may do with one member. These are the API's rules, see orgs/members.ts. */
export function rightsOver(member: MemberDTO, actor: Actor): MemberRights {
  const none = { change: false, leave: false };
  if (!hasRole(actor, 'admin') || member.role === 'owner') return none;
  if (member.userId === actor.id) return { change: false, leave: true };
  return { change: member.role !== 'admin' || actor.role === 'owner', leave: false };
}
