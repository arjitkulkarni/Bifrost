/**
 * Unit tests of the API client, with `fetch` replaced by a stub. They run with `node --test` and
 * need no installed packages.
 *
 * The stub answers with the response this app expects, so these tests keep passing when the real
 * API changes. That gap between two green repositories is what the demo is about.
 */
import assert from 'node:assert/strict';
import { afterEach, describe, it, mock } from 'node:test';
import { getUser, listUsers, type User } from '../src/api/users.ts';
import { HttpError } from '../src/lib/http.ts';

const ada: User = {
  id: '1',
  name: 'Ada Lovelace',
  email: 'ada@example.com',
  plan: 'pro',
  phone: '+44 20 7946 0018',
};

function stubFetch(status: number, body: unknown) {
  return mock.method(globalThis, 'fetch', async () => Response.json(body, { status }));
}

afterEach(() => mock.restoreAll());

describe('users client', () => {
  it('loads one user and escapes the id', async () => {
    const fetchStub = stubFetch(200, ada);
    assert.deepEqual(await getUser('a/b'), ada);
    assert.equal(fetchStub.mock.calls[0]?.arguments[0], '/api/users/a%2Fb');
  });

  it('unwraps the list', async () => {
    stubFetch(200, { items: [ada] });
    assert.deepEqual(await listUsers(), [ada]);
  });

  it('turns an error status into an HttpError', async () => {
    stubFetch(404, { error: { code: 'not_found', message: 'User not found' } });
    await assert.rejects(
      getUser('2'),
      (error) => error instanceof HttpError && error.status === 404,
    );
  });
});
