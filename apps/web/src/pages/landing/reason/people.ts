import type { Commit } from './code';

/** What the example web app gets from the API, and what it does with it. */

/** The documents in examples/demo-api/scripts/migration-fixtures.json, in the order of the API. */
const STORED = [
  { id: '665f1c2a9d3e4b0012a1b001', who: 'Ada Lovelace', email: 'ada@example.com', plan: 'pro' },
  { id: '665f1c2a9d3e4b0012a1b003', who: 'Alan Turing', email: 'alan@example.com', plan: 'free' },
  { id: '665f1c2a9d3e4b0012a1b002', who: 'Grace Hopper', email: 'grace@example.com', plan: 'free' },
];

export interface User {
  id: string;
  fullName?: string;
  name?: string;
  email: string;
  plan: string;
}

/** toUserResponse() of each commit. */
export const respond = (commit: Commit): User[] =>
  STORED.map(({ id, who, email, plan }) => ({
    id,
    ...(commit !== 'main' && { fullName: who }),
    ...(commit !== 'renamed' && { name: who }),
    email,
    plan,
  }));

/** src/lib/initials.ts of the web app. It trusts the type, and the type is wrong now. */
export function initials(fullName: string): string {
  const words = fullName.trim().split(/\s+/).filter(Boolean);
  const chosen = words.length > 1 ? [words[0], words[words.length - 1]] : words;
  return chosen.map((word) => word?.charAt(0).toUpperCase() ?? '').join('');
}
