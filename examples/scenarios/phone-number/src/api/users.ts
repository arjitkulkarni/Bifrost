/**
 * Client for the user endpoints of the Accounts API.
 *
 * `User` is this app's own description of the response. The API lives in another repository, so
 * the compiler cannot tell when the two drift apart.
 */
import { getJson } from '../lib/http.ts';

export interface User {
  id: string;
  name: string;
  email: string;
  plan: 'free' | 'pro';
  phone: string;
}

interface UserList {
  items: User[];
}

export async function listUsers(signal?: AbortSignal): Promise<User[]> {
  const { items } = await getJson<UserList>('/api/users', signal);
  return items;
}

export function getUser(id: string, signal?: AbortSignal): Promise<User> {
  return getJson<User>(`/api/users/${encodeURIComponent(id)}`, signal);
}
