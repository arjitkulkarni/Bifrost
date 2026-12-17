import { useSyncExternalStore } from 'react';
import type { Role } from '@bifrost/shared';
import { stableId } from './ids';

/**
 * Who changes in the sample workspace are recorded as. The app shell calls setActingUser with the
 * signed-in account; without one, a sample identity is used. Keeping this as plain module state
 * means the data layer does not depend on the auth provider.
 */

export interface Actor {
  id: string;
  name: string;
  email: string;
  role: Role;
  /** True for the built-in identity, false for a signed-in account. */
  sample: boolean;
}

/** Same person as the owner in the sample member list. */
export const SAMPLE_ACTOR: Actor = {
  id: stableId('user:robin-ekdahl'),
  name: 'Robin Ekdahl',
  email: 'robin.ekdahl@example.com',
  role: 'owner',
  sample: true,
};

const RANK: Record<Role, number> = {
  viewer: 10,
  developer: 20,
  reviewer: 30,
  admin: 40,
  owner: 50,
};
export const hasRole = (actor: Actor, minimum: Role) => RANK[actor.role] >= RANK[minimum];

let current: Actor = SAMPLE_ACTOR;
const listeners = new Set<() => void>();

/** Pass the signed-in user, or null to go back to the sample identity. */
export function setActingUser(
  user: { id: string; name: string; email?: string; role: Role } | null,
): void {
  const next = user
    ? { id: user.id, name: user.name, email: user.email ?? '', role: user.role, sample: false }
    : SAMPLE_ACTOR;
  const same = (['id', 'name', 'email', 'role', 'sample'] as const).every(
    (k) => next[k] === current[k],
  );
  if (same) return;
  current = next;
  for (const listener of [...listeners]) listener();
}

export const getActingUser = (): Actor => current;

export function subscribeActingUser(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The identity in the sample workspace. Screens use useActingUser from ./view instead. */
export const useSampleActor = (): Actor =>
  useSyncExternalStore(subscribeActingUser, getActingUser, getActingUser);
