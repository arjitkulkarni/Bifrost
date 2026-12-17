/**
 * Unit tests of the user service. They run with `node --test` and need no database and no
 * installed packages, because the service loads its Mongoose model only when it queries.
 *
 * They describe what this repository promises. Whether other repositories still read the same
 * fields is something they cannot know.
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  normalizePlan,
  sortUsers,
  toUserResponse,
  type UserDocumentLike,
  type UserResponse,
} from '../src/services/userService.ts';

const ada: UserDocumentLike = {
  _id: { toString: () => '665f1c2a9d3e4b0012a1b001' },
  fullName: 'Ada Lovelace',
  email: 'ada@example.com',
  plan: 'pro',
};

describe('toUserResponse', () => {
  it('maps a stored document to the public response', () => {
    assert.deepEqual(toUserResponse(ada), {
      id: '665f1c2a9d3e4b0012a1b001',
      fullName: 'Ada Lovelace',
      name: 'Ada Lovelace',
      email: 'ada@example.com',
      plan: 'pro',
    });
  });

  it('does not expose stored fields that are not part of the contract', () => {
    const stored = { ...ada, passwordHash: 'secret' };
    assert.equal('passwordHash' in toUserResponse(stored), false);
  });
});

describe('the deprecated name field', () => {
  it('always holds the same value as fullName', () => {
    const response = toUserResponse({ ...ada, fullName: 'Grace Hopper' });
    assert.equal(response.name, response.fullName);
  });
});

describe('normalizePlan', () => {
  it('serves missing and unknown plans as free', () => {
    for (const plan of [undefined, null, '', 'enterprise'])
      assert.equal(normalizePlan(plan), 'free');
    assert.equal(normalizePlan('pro'), 'pro');
  });
});

describe('sortUsers', () => {
  const user = (id: string, fullName: string): UserResponse => ({
    id,
    fullName,
    name: fullName,
    email: `${id}@example.com`,
    plan: 'free',
  });

  it('sorts by full name, then by id, and leaves its input alone', () => {
    const users = [user('3', 'Grace'), user('2', 'Ada'), user('1', 'Ada')];
    assert.deepEqual(
      sortUsers(users).map((u) => u.id),
      ['1', '2', '3'],
    );
    assert.equal(users[0]?.id, '3');
  });
});
