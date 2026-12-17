import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fail, fakeApi, setSessionCookie, UNREACHABLE } from '@/testing/live';
import { api, fieldErrorsOf, isApiError, onSessionEvent, type SessionEvent } from './api';

const NO_SESSION = fail(401, 'unauthorized', 'No session');

let events: SessionEvent[];
let stop: () => void;
beforeEach(() => {
  events = [];
  stop = onSessionEvent((event) => events.push(event));
});
afterEach(() => {
  stop();
  setSessionCookie(null);
});

describe('an access token that has run out', () => {
  /** Refuses everything until the session was renewed. */
  const expired = (refresh: unknown = null) => {
    let valid = false;
    return fakeApi({
      'GET /projects': () => (valid ? [] : NO_SESSION),
      'GET /releases': () => (valid ? [] : NO_SESSION),
      'POST /auth/refresh': () => {
        if (refresh === null) valid = true;
        return refresh;
      },
    });
  };

  it('is renewed once for all requests that ran into it, and they are sent again', async () => {
    setSessionCookie();
    const server = expired();
    await expect(Promise.all([api.get('/projects'), api.get('/releases')])).resolves.toEqual([
      [],
      [],
    ]);
    expect(server.sent('POST /auth/refresh')).toHaveLength(1);
    expect(events).toEqual([]);
  });

  it('ends the session when the API refuses to renew it', async () => {
    setSessionCookie();
    expired(NO_SESSION);
    await expect(api.get('/projects')).rejects.toMatchObject({ status: 401 });
    expect(events).toEqual(['unauthorized']);
  });

  it.each([
    ['cannot be reached', UNREACHABLE],
    ['fails', fail(502, 'upstream_error', 'Bad gateway')],
    ['is asked too often', fail(429, 'rate_limited', 'Slow down')],
  ])('does not end the session when the API %s', async (_, answer) => {
    setSessionCookie();
    expired(answer);
    await expect(api.get('/projects')).rejects.toMatchObject({ status: 0, code: 'network_error' });
    expect(events).toEqual([]);
  });

  it('is renewed by one tab at a time', async () => {
    setSessionCookie();
    const server = expired();
    const request = vi.fn((_name: string, task: () => Promise<unknown>) => task());
    vi.stubGlobal('navigator', Object.assign(Object.create(navigator), { locks: { request } }));
    await api.get('/projects');
    expect(request).toHaveBeenCalledWith('bifrost-session', expect.any(Function));
    expect(server.sent('POST /auth/refresh')).toHaveLength(1);
  });

  it('is never renewed for a visitor who has no session', async () => {
    const server = expired();
    await expect(api.get('/projects')).rejects.toMatchObject({ status: 401 });
    expect(server.sent('POST /auth/refresh')).toHaveLength(0);
  });
});

describe('errors', () => {
  it('carry what the API said, and field errors by the first part of their path', async () => {
    fakeApi({
      'POST /projects': fail(400, 'validation_error', 'Check the input', [
        { path: 'name', message: 'Too short' },
        { path: 'policy.weights.change', message: 'Must add up to 1' },
        { path: 'policy.blockAbove', message: 'Second message for the same field' },
      ]),
    });
    const error: unknown = await api.post('/projects', {}).catch((e: unknown) => e);
    expect(isApiError(error) && error).toMatchObject({
      status: 400,
      code: 'validation_error',
      message: 'Check the input',
      requestId: 'req-test',
    });
    expect(fieldErrorsOf(error)).toEqual({ name: 'Too short', policy: 'Must add up to 1' });
  });

  it('say when a refusal has to do with the role or with another organisation', async () => {
    fakeApi({
      'GET /audit': fail(403, 'forbidden', 'Not for you'),
      'GET /projects': fail(409, 'organization_changed', 'Another organisation is active'),
      'PATCH /projects/1': fail(409, 'conflict', 'Changed by somebody else'),
    });
    await expect(api.get('/audit')).rejects.toThrow();
    await expect(api.get('/projects')).rejects.toThrow();
    await expect(api.patch('/projects/1', {})).rejects.toThrow();
    expect(events).toEqual(['forbidden', 'organization_changed']);
  });
});
