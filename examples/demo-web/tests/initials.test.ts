import assert from 'node:assert/strict';
import { it } from 'node:test';
import { initials } from '../src/lib/initials.ts';

it('takes the first letters of the first and the last word', () => {
  assert.equal(initials('Ada Lovelace'), 'AL');
  assert.equal(initials('  ada king   lovelace '), 'AL');
  assert.equal(initials('Plato'), 'P');
  assert.equal(initials(''), '');
});
