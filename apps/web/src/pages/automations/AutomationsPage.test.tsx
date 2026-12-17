import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { Toaster } from 'sonner';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { workspace } from '@/data/workspace';
import { createQueryClient } from '@/lib/queryClient';
import AutomationsPage from './AutomationsPage';

const fetchMock = vi.fn();

async function open(path = '') {
  const router = createMemoryRouter([{ path: '/app/automations', Component: AutomationsPage }], {
    initialEntries: [`/app/automations${path}`],
  });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
      <Toaster />
    </QueryClientProvider>,
  );
  return userEvent.setup();
}

beforeEach(async () => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
  await workspace.reset();
});

describe('Webhooks', () => {
  it('creates one and reveals its secret only when asked', async () => {
    const user = await open();
    await screen.findAllByRole('listitem');
    await user.click(screen.getByRole('button', { name: 'Add webhook' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.type(dialog.getByLabelText('Name'), 'Release notes');
    await user.type(dialog.getByLabelText('Address'), 'https://hooks.example.com/notes');
    await user.click(dialog.getAllByRole('checkbox')[0]!);
    await user.click(dialog.getByRole('button', { name: 'Add webhook' }));

    const show = await dialog.findByRole('button', { name: 'Show the signing secret' });
    const secret = dialog.getByRole('group', { name: 'The signing secret', hidden: true });
    expect(secret).toBeEmptyDOMElement();
    await user.click(show);
    expect(secret.querySelector('code')?.textContent?.length).toBeGreaterThan(20);
    expect((await workspace.getState()).webhooks.map((w) => w.name)).toContain('Release notes');
  });

  it('keeps the last event of a webhook and says why', async () => {
    const before = (await workspace.getState()).webhooks[0]!;
    const only = before.events[0]!;
    await workspace.transact((state) => ({
      state: {
        ...state,
        webhooks: state.webhooks.map((w) => (w.id === before.id ? { ...w, events: [only] } : w)),
      },
      result: undefined,
    }));
    const user = await open();
    const row = await screen.findByRole('listitem', { name: before.name });
    const box = within(row)
      .getAllByRole('checkbox')
      .find((c) => (c as HTMLInputElement).checked)!;
    await user.click(box);
    expect(await screen.findByText(`Could not change ${before.name}`)).toBeInTheDocument();
    expect(box).toBeChecked();
  });

  it('builds and signs a test request without sending anything', async () => {
    const { webhooks } = await workspace.getState();
    const user = await open();
    const row = await screen.findByRole('listitem', { name: webhooks[0]!.name });
    await user.click(within(row).getByRole('button', { name: /^Test/ }));
    const dialog = within(await screen.findByRole('dialog'));
    expect(await dialog.findByText('Not sent')).toBeInTheDocument();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('API keys', () => {
  it('creates and revokes a key', async () => {
    const user = await open('?tab=keys');
    await screen.findByText('May do');
    await user.click(screen.getByRole('button', { name: 'Create key' }));
    const dialog = within(screen.getByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Create key' }));
    expect(dialog.getByLabelText('Name')).toHaveFocus();
    expect(dialog.getByLabelText('Name')).toHaveAccessibleDescription(/what uses it/);
    await user.type(dialog.getByLabelText('Name'), 'nightly report');
    await user.click(dialog.getByRole('button', { name: 'Create key' }));
    await user.click(await dialog.findByRole('button', { name: 'Done' }));

    await user.click(await screen.findByRole('button', { name: /^Revoke.*nightly report/ }));
    await user.click(
      within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Revoke key' }),
    );
    await waitFor(async () =>
      expect((await workspace.getState()).apiKeys.map((k) => k.name)).not.toContain(
        'nightly report',
      ),
    );
  });
});
