import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MeDTO } from '@bifrost/shared';
import { AuthProvider } from '@/app/auth';
import { setActingUser } from '@/data/actor';
import { workspace } from '@/data/workspace';
import { createQueryClient } from '@/lib/queryClient';
import SettingsPage from './SettingsPage';

const me: MeDTO = {
  user: { id: 'u1', name: 'Ada', email: 'ada@example.com', createdAt: '2026-12-01T00:00:00.000Z' },
  memberships: [
    { organizationId: 'o1', organizationName: 'Acme', organizationSlug: 'acme', role: 'owner' },
    { organizationId: 'o2', organizationName: 'Orbit', organizationSlug: 'orbit', role: 'viewer' },
  ],
  activeOrganizationId: 'o1',
  role: 'owner',
  csrfToken: 'csrf-token-0123456789',
};
const meta = {
  version: '1.0.0',
  environment: 'test',
  features: {
    grokConfigured: false,
    githubServerToken: true,
    vercelServerToken: false,
    localRepositories: false,
    localRunner: false,
    inMemoryDatabase: true,
    workerMode: 'inline',
  },
};

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Stands in for the API. A path without an answer behaves like a server that is down. */
let answers: Record<string, () => Response>;
const calls: string[] = [];

async function open(path: string) {
  const router = createMemoryRouter([{ path: '/app/settings', Component: SettingsPage }], {
    initialEntries: [`/app/settings${path}`],
  });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <AuthProvider>
        <RouterProvider router={router} />
      </AuthProvider>
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(async () => {
  calls.length = 0;
  answers = {
    '/api/health': () =>
      json(200, { status: 'ok', version: '1.0.0', time: '2026-12-15T10:00:00Z' }),
    '/api/ready': () => json(200, { status: 'ready', database: 'connected' }),
    '/api/v1/meta': () => json(200, meta),
  };
  vi.stubGlobal('fetch', async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = new URL(String(input), 'http://localhost').pathname;
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    const answer = answers[path];
    if (!answer) throw new TypeError('Failed to fetch');
    return answer();
  });
  await workspace.reset();
});
afterEach(() => {
  document.cookie = 'bf_csrf=; path=/; max-age=0';
  setActingUser(null);
});

describe('Account', () => {
  it('invites a visitor to sign in, and brings them back here', async () => {
    await open('?tab=account');
    const create = screen.getByRole('link', { name: 'Create an account' });
    expect(create.getAttribute('href')).toContain(encodeURIComponent('/app/settings?tab=account'));
    expect(screen.getByRole('link', { name: 'Sign in' })).toBeInTheDocument();
    expect(await screen.findByText(/in-memory database/)).toBeInTheDocument();
  });

  it('shows the account and switches organisation through the API', async () => {
    document.cookie = 'bf_csrf=csrf-token-0123456789; path=/';
    answers['/api/v1/auth/me'] = () => json(200, me);
    answers['/api/v1/auth/switch-org'] = () => json(200, { ...me, activeOrganizationId: 'o2' });
    const user = await open('');
    expect(await screen.findByText('ada@example.com')).toBeInTheDocument();
    const orbit = screen.getByText('Orbit').closest('li')!;
    await user.click(within(orbit).getByRole('button', { name: 'Switch to this one' }));
    expect(await within(orbit).findByText('Working here')).toBeInTheDocument();
    expect(calls).toContain('POST /api/v1/auth/switch-org');
  });
});

describe('Organisation', () => {
  it('rejects a period out of range, then saves what changed', async () => {
    const user = await open('?tab=organisation');
    const days = await screen.findByLabelText('Keep evidence and analyses for');
    expect(screen.getByRole('button', { name: 'Save changes' })).toBeDisabled();
    await user.clear(days);
    await user.type(days, '3');
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    expect(screen.getByText('Enter a whole number of days from 7 to 3,650.')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: '1 year' }));
    await user.click(screen.getByRole('button', { name: 'Save changes' }));
    await waitFor(async () =>
      expect((await workspace.getState()).organization.settings.dataRetentionDays).toBe(365),
    );
    expect(await screen.findByRole('button', { name: 'Save changes' })).toBeDisabled();
  });

  it('is read-only below the admin role and says why', async () => {
    setActingUser({ id: 'u2', name: 'Vi', role: 'viewer' });
    await open('?tab=organisation');
    expect(await screen.findByLabelText('Name')).toBeDisabled();
    expect(screen.getByText(/Your role is viewer/)).toBeInTheDocument();
  });
});

describe('Members', () => {
  it('adds, changes and removes a member', async () => {
    const user = await open('?tab=members');
    await screen.findByText('Robin Ekdahl');
    expect(screen.queryByRole('button', { name: 'Remove Robin Ekdahl' })).toBeNull();

    await user.click(screen.getByRole('button', { name: 'Add member' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Email'), 'not an address');
    await user.click(dialog.getByRole('button', { name: 'Add member' }));
    await waitFor(() => expect(dialog.getByLabelText('Email')).toHaveFocus());
    expect(dialog.getByLabelText('Email')).toHaveAccessibleDescription(/complete email address/);
    await user.clear(dialog.getByLabelText('Email'));
    await user.type(dialog.getByLabelText('Email'), 'lena.holm@example.com');
    await user.click(dialog.getByRole('button', { name: 'Add member' }));

    const role = await screen.findByLabelText('Role of Lena Holm');
    await user.selectOptions(role, 'reviewer');
    const find = async () =>
      (await workspace.getState()).members.find((m) => m.email === 'lena.holm@example.com');
    await waitFor(async () => expect((await find())?.role).toBe('reviewer'));

    await user.click(screen.getByRole('button', { name: 'Remove Lena Holm' }));
    await user.click(screen.getByRole('button', { name: 'Remove member' }));
    await waitFor(() => expect(screen.queryByText('Lena Holm')).toBeNull());
    expect(await find()).toBeUndefined();
  });
});

describe('Integrations and System', () => {
  it('says where each service is connected, without offering a field for a token', async () => {
    await open('?tab=integrations');
    expect(await screen.findByText(/nothing is connected here/)).toBeInTheDocument();
    for (const name of [/GitHub/, /Vercel/, /xAI/])
      expect(screen.getByRole('heading', { name })).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('shows live answers, and says so when they stop', async () => {
    const user = await open('?tab=system');
    expect(await screen.findByText('Answering')).toBeInTheDocument();
    expect(screen.getByText('Connected')).toBeInTheDocument();
    answers = {};
    await user.click(screen.getByRole('button', { name: 'Check now' }));
    expect(await screen.findByText('Not answering')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: /last 2 checks.*1 got no answer/ })).toBeInTheDocument();
  });
});

describe('Sample data', () => {
  it('lists what changed and resets it after asking', async () => {
    await workspace.transact((state) => ({
      state: { ...state, webhooks: [] },
      result: undefined,
    }));
    const user = await open('?tab=sample');
    expect(screen.getByText('Webhooks')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reset sample workspace' }));
    await user.click(screen.getByRole('button', { name: 'Reset workspace' }));
    expect(await screen.findByText('Nothing yet')).toBeInTheDocument();
    expect((await workspace.getState()).webhooks).not.toHaveLength(0);
  });
});
