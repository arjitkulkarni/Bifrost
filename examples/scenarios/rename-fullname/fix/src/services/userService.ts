/**
 * User service: the single place that turns stored user documents into the public
 * `UserResponse` contract served by GET /api/users and GET /api/users/:id.
 *
 * Other repositories (for example the customer web app) read these fields, so changing
 * `UserResponse` is a cross-repository contract change. The mapping is a pure function so it
 * can be unit-tested without a database. The Mongoose model is loaded lazily inside the data
 * access functions for the same reason: `node --test` can import this module without the
 * database driver being installed.
 */
import type { UserRecord } from '../models/User.ts';

export interface UserResponse {
  id: string;
  fullName: string;
  name: string; // Deprecated alias of fullName, kept until no consumer reads it.
  email: string;
  plan: 'free' | 'pro';
}

/** The stored fields the mapper needs; a structural subset of UserRecord. */
export interface UserDocumentLike {
  _id: { toString(): string } | string;
  fullName: string;
  email: string;
  plan?: string | null;
}

/** Unknown or missing plans are served as 'free' so clients never see unexpected values. */
export function normalizePlan(plan: string | null | undefined): UserResponse['plan'] {
  return plan === 'pro' ? 'pro' : 'free';
}

export function toUserResponse(doc: UserDocumentLike): UserResponse {
  return {
    id: String(doc._id),
    fullName: doc.fullName,
    name: doc.fullName,
    email: doc.email,
    plan: normalizePlan(doc.plan),
  };
}

/** Sorts by full name then id so list responses are stable across requests. */
export function sortUsers(users: UserResponse[]): UserResponse[] {
  return [...users].sort(
    (a, b) => a.fullName.localeCompare(b.fullName) || a.id.localeCompare(b.id),
  );
}

export async function getUser(id: string): Promise<UserRecord | null> {
  const { User } = await import('../models/User.ts');
  return User.findById(id).lean<UserRecord>().exec();
}

export async function listUsers(limit = 50): Promise<UserRecord[]> {
  const { User } = await import('../models/User.ts');
  return User.find().sort({ fullName: 1 }).limit(limit).lean<UserRecord[]>().exec();
}
