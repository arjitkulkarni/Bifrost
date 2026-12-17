import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeDTO } from '@bifrost/shared';
import { api, ORGANIZATION_HEADER } from '@/lib/api';
import { fail, fakeApi, ME, setSessionCookie as setCookie, UNREACHABLE } from '@/testing/live';
import { AuthProvider, useAuth, type AuthContextValue } from './auth';

const me: MeDTO = {
  user: { id: 'u1', name: 'Ada', email: 'ada@example.com', createdAt: '2026-12-01T00:00:00.000Z' },
  memberships: [
    { organizationId: 'o1', organizationName: 'Acme', organizationSlug: 'acme', role: 'owner' },
  ],
  activeOrganizationId: 'o1',
  role: 'owner',
  csrfToken: 'csrf-token-0123456789',
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

const setSessionCookie = () => (document.cookie = 'bf_csrf=csrf-token-0123456789; path=/');
const clearSessionCookie = () => (document.cookie = 'bf_csrf=; path=/; max-age=0');

let auth: AuthContextValue;
function Probe() {
  auth = useAuth();
  return (
    <p>
      {auth.status} {auth.me?.user.name} {auth.unreachable && 'unreachable'}
    </p>
  );
}
const renderAuth = () =>
  render(
    <AuthProvider>
      <Probe />
    </AuthProvider>,
  );

const fetchMock = vi.fn<typeof fetch>();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(clearSessionCookie);

describe('AuthProvider', () => {
  it('makes no request for a visitor without a session cookie', async () => {
    renderAuth();
    expect(screen.getByText(/anonymous/)).toBeInTheDocument();
    await act(async () => {});
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('restores the account when a session cookie exists', async () => {
    setSessionCookie();
    fetchMock.mockResolvedValue(json(200, me));
    renderAuth();
    expect(screen.getByText(/loading/)).toBeInTheDocument();
    expect(await screen.findByText(/authenticated Ada/)).toBeInTheDocument();
  });

  it('becomes anonymous when the session has ended', async () => {
    setSessionCookie();
    fetchMock.mockImplementation(async () =>
      json(401, { error: { code: 'unauthorized', message: 'Session expired' } }),
    );
    renderAuth();
    await waitFor(() => expect(screen.getByText('anonymous')).toBeInTheDocument());
  });

  it('says so when the API cannot be reached, instead of claiming nobody is signed in', async () => {
    setSessionCookie();
    fetchMock.mockRejectedValue(new TypeError('Failed to fetch'));
    renderAuth();
    expect(await screen.findByText(/anonymous unreachable/)).toBeInTheDocument();
  });

  it('keeps the account when signing out fails, and clears it when it succeeds', async () => {
    renderAuth();
    fetchMock.mockResolvedValueOnce(json(200, me));
    await act(() => auth.login({ email: 'ada@example.com', password: 'x' }));
    expect(screen.getByText(/authenticated Ada/)).toBeInTheDocument();

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'));
    await act(() => expect(auth.logout()).rejects.toThrow(/reach/));
    expect(screen.getByText(/authenticated Ada/)).toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    await act(() => auth.logout());
    expect(screen.getByText('anonymous')).toBeInTheDocument();
  });
});

describe('a session that changes while the page is open', () => {
  const signedIn = async (routes = {}) => {
    setCookie();
    const server = fakeApi({ 'GET /auth/me': ME, ...routes });
    renderAuth();
    await screen.findByText(/authenticated/);
    return server;
  };
  /** Lets the provider believe that its last answer is an hour old. */
  const anHourLater = () => {
    const now = Date.now();
    vi.spyOn(Date, 'now').mockReturnValue(now + 3_600_000);
  };
  afterEach(() => vi.restoreAllMocks());

  it('tells signing out apart from a session that has run out', async () => {
    const server = await signedIn({ 'POST /auth/logout': null });
    await act(() => auth.logout());
    expect(auth).toMatchObject({ status: 'anonymous', ended: 'signed_out' });
    act(() => auth.acknowledgeEnd());
    expect(auth.ended).toBeNull();

    server.set({
      'POST /auth/login': ME,
      'GET /projects': fail(401, 'unauthorized', 'No session'),
      'POST /auth/refresh': fail(401, 'unauthorized', 'No session'),
    });
    await act(() => auth.login({ email: 'ada@example.com', password: 'x' }));
    expect(auth.ended).toBeNull();
    await act(() => expect(api.get('/projects')).rejects.toThrow('No session'));
    expect(auth).toMatchObject({ status: 'anonymous', ended: 'expired' });
  });

  it('notices on return that another tab has signed out', async () => {
    await signedIn();
    setCookie(null);
    fireEvent.focus(window);
    await waitFor(() => expect(auth).toMatchObject({ status: 'anonymous', ended: 'signed_out' }));
  });

  it('notices on return that another tab has signed in as somebody else', async () => {
    const server = await signedIn();
    const other = { ...ME, user: { ...ME.user, name: 'Grace' }, csrfToken: 'another-token' };
    setCookie('another-token');
    server.set({ 'GET /auth/me': other });
    fireEvent.focus(window);
    expect(await screen.findByText(/authenticated Grace/)).toBeInTheDocument();
  });

  it('keeps somebody signed in while the API does not answer', async () => {
    const server = await signedIn();
    server.set({ 'GET /auth/me': UNREACHABLE });
    anHourLater();
    fireEvent.focus(window);
    await waitFor(() => expect(server.sent('GET /auth/me')).toHaveLength(2));
    expect(auth).toMatchObject({ status: 'authenticated', unreachable: false });
  });

  it('names the organisation in every request, and asks again when the session has moved', async () => {
    const moved = { ...ME, activeOrganizationId: 'o2', role: 'viewer' as const };
    const server = await signedIn({
      'GET /projects': fail(409, 'organization_changed', 'Another organisation is active'),
    });
    server.set({ 'GET /auth/me': moved });
    await act(() => expect(api.get('/projects')).rejects.toThrow('Another organisation'));
    expect(server.sent('GET /projects')[0]!.headers[ORGANIZATION_HEADER]).toBe(
      ME.activeOrganizationId,
    );
    expect(server.sent('GET /auth/me')[0]!.headers[ORGANIZATION_HEADER]).toBeUndefined();
    await waitFor(() => expect(auth.me?.activeOrganizationId).toBe('o2'));
  });

  it('reads the role again when something was refused, but not for every refusal', async () => {
    const server = await signedIn({ 'GET /audit': fail(403, 'forbidden', 'Not for your role') });
    server.set({ 'GET /auth/me': { ...ME, role: 'viewer' } });
    const refused = () => act(() => expect(api.get('/audit')).rejects.toThrow('Not for your role'));
    await refused();
    expect(auth.me?.role).toBe('owner');

    anHourLater();
    await refused();
    await waitFor(() => expect(auth.me?.role).toBe('viewer'));
    await refused();
    expect(server.sent('GET /auth/me')).toHaveLength(2);
  });

  it('ignores an answer about the session that was overtaken by signing out', async () => {
    const server = await signedIn({ 'POST /auth/logout': null });
    let answer: (me: MeDTO) => void = () => {};
    server.set({ 'GET /auth/me': () => new Promise((resolve) => (answer = resolve)) });
    act(() => void auth.refresh());
    await waitFor(() => expect(server.sent('GET /auth/me')).toHaveLength(2));
    await act(() => auth.logout());
    await act(async () => answer(ME));
    expect(auth.status).toBe('anonymous');
  });
});
