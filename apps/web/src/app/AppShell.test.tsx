import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, describe, expect, it } from 'vitest';
import type { MeDTO } from '@bifrost/shared';
import { useActingUser, useWorkspaceView } from '@/data/view';
import { createQueryClient } from '@/lib/queryClient';
import LoginPage from '@/pages/auth/LoginPage';
import { fail, fakeApi, ME, setSessionCookie, UNREACHABLE } from '@/testing/live';
import AppShell from './AppShell';
import { AuthProvider } from './auth';
import { chooseSample } from './workspaceChoice';

/** Stands for any page: says whose workspace it was given. */
function Page() {
  const view = useWorkspaceView();
  const actor = useActingUser();
  return (
    <h1>
      {view.kind === 'live' ? view.organizationName : 'the sample'} as {actor.role}
    </h1>
  );
}

function open(url: string, routes = {}) {
  const server = fakeApi({
    'GET /auth/me': ME,
    'GET /meta': fail(503, 'unavailable', ''),
    ...routes,
  });
  const router = createMemoryRouter(
    [
      {
        path: '/app',
        Component: AppShell,
        children: [
          { index: true, Component: Page },
          { path: '*', Component: Page },
        ],
      },
      { path: '/login', Component: LoginPage },
    ],
    { initialEntries: [url] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  const address = () => router.state.location.pathname + router.state.location.search;
  return { server, router, address, user: userEvent.setup() };
}

afterEach(() => {
  setSessionCookie(null);
  chooseSample(false);
});

describe('which workspace the pages show', () => {
  it('is the sample for a visitor without an account', async () => {
    const { server } = open('/app');
    expect(await screen.findByRole('heading', { name: /the sample/ })).toBeInTheDocument();
    expect(server.calls).toHaveLength(0);
  });

  it('is the organisation of somebody who is signed in, and nothing until that is known', async () => {
    setSessionCookie();
    open('/app/projects');
    expect(screen.getByText('Checking your session', { selector: 'main *' })).toBeInTheDocument();
    expect(screen.queryByText(/the sample/)).not.toBeInTheDocument();
    expect(await screen.findByRole('heading', { name: 'Northwind as owner' })).toBeInTheDocument();
  });

  it('is the sample when a link asks for it, and stays so in this tab', async () => {
    setSessionCookie();
    const { address, user } = open('/app/pull-requests?workspace=sample&state=open');
    // Everything in the sample may be tried, whatever the role in the organisation is.
    expect(await screen.findByRole('heading', { name: 'the sample as owner' })).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe('/app/pull-requests?state=open'));

    await user.click(screen.getByRole('button', { name: /^Sample workspace/ }));
    await user.click(await screen.findByRole('button', { name: 'Go to Northwind' }));
    expect(await screen.findByRole('heading', { name: 'Northwind as owner' })).toBeInTheDocument();
    expect(address()).toBe('/app');
  });

  it('is not guessed while the API cannot say who is signed in', async () => {
    setSessionCookie();
    const { server, user } = open('/app', { 'GET /auth/me': UNREACHABLE });
    expect(
      await screen.findByRole('heading', { name: 'The API is not answering' }),
    ).toBeInTheDocument();
    server.set({ 'GET /auth/me': ME });
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByRole('heading', { name: 'Northwind as owner' })).toBeInTheDocument();
  });
});

describe('the end of a session', () => {
  it('leads to the sign-in page, and from there to the sample', async () => {
    setSessionCookie();
    const { address, user } = open('/app/projects/123', { 'POST /auth/logout': null });
    await user.click(await screen.findByRole('button', { name: 'Account: Ada Lindqvist' }));
    await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
    expect(await screen.findByText('You are signed out.')).toBeInTheDocument();
    expect(address()).toBe('/login');

    await user.click(screen.getByRole('link', { name: /Explore the sample workspace/ }));
    expect(await screen.findByRole('heading', { name: /the sample/ })).toBeInTheDocument();
    await waitFor(() => expect(address()).toBe('/app'));
  });

  it('brings somebody whose session ran out back to the page they were on', async () => {
    setSessionCookie();
    const { address, server, user } = open('/app/projects/123?tab=risk', {
      'POST /auth/login': ME,
    });
    await screen.findByRole('heading', { name: 'Northwind as owner' });
    server.set({
      'GET /auth/me': fail(401, 'unauthorized', 'No session'),
      'POST /auth/refresh': fail(401, 'unauthorized', 'No session'),
    });
    // Another sign-in somewhere replaced the cookie, so coming back to the tab asks again.
    setSessionCookie('a-new-one');
    window.dispatchEvent(new Event('focus'));
    expect(await screen.findByText(/Your session has ended/)).toBeInTheDocument();
    expect(address()).toBe('/login?next=%2Fapp%2Fprojects%2F123%3Ftab%3Drisk');

    await user.type(screen.getByRole('textbox', { name: /Email/ }), 'ada@example.com');
    await user.type(screen.getByLabelText(/^Password/), 'Correct-horse-9');
    await user.click(screen.getByRole('button', { name: 'Sign in' }));
    await waitFor(() => expect(address()).toBe('/app/projects/123?tab=risk'));
  });

  it('starts another organisation at its overview', async () => {
    const other = { organizationId: 'o2', organizationName: 'Orbit', organizationSlug: 'orbit' };
    const both: MeDTO = { ...ME, memberships: [...ME.memberships, { ...other, role: 'viewer' }] };
    setSessionCookie();
    const { address, user } = open('/app/projects/123', {
      'GET /auth/me': both,
      'POST /auth/switch-org': { ...both, activeOrganizationId: 'o2', role: 'viewer' },
    });
    await user.click(await screen.findByRole('button', { name: 'Account: Ada Lindqvist' }));
    await user.click(await screen.findByRole('menuitemradio', { name: /Orbit/ }));
    expect(await screen.findByRole('heading', { name: 'Orbit as viewer' })).toBeInTheDocument();
    expect(address()).toBe('/app');
  });
});
