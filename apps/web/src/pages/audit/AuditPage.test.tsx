import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createQueryClient } from '@/lib/queryClient';
import { workspace } from '@/data/workspace';
import AuditPage from './AuditPage';

/** The replay is animation only, so these tests run it the way reduced motion does. */
const reduceMotion = () =>
  vi.spyOn(window, 'matchMedia').mockImplementation(
    (media) =>
      ({
        matches: media.includes('reduce'),
        media,
        addEventListener() {},
      }) as unknown as MediaQueryList,
  );

async function open(path = '/app/audit') {
  const router = createMemoryRouter([{ path: '/app/audit', Component: AuditPage }], {
    initialEntries: [path],
  });
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { name: /entries, not checked yet/ });
  return { router, user: userEvent.setup() };
}

beforeEach(async () => {
  reduceMotion();
  await workspace.reset();
});

describe('AuditPage', () => {
  it('finds an altered entry, and holds again once it is restored', async () => {
    const { user } = await open('/app/audit?entry=200');
    await user.click(screen.getByRole('button', { name: 'Verify the chain' }));
    const total = (await workspace.getState()).audit.length;
    await screen.findByRole('heading', {
      name: `The chain holds: ${total} of ${total} entries match`,
    });

    await user.click(screen.getByRole('button', { name: 'Tamper with entry 200' }));
    await screen.findByRole('heading', { name: 'Entry 200 was rewritten in storage' });
    // Nothing on the page may give it away before the check has run.
    expect(screen.queryByText(/hashes differ/)).not.toBeInTheDocument();
    expect(screen.queryByText('Altered')).not.toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Verify the chain' }));
    await screen.findByRole('heading', { name: 'The chain breaks at entry 200' });
    expect(await screen.findByText(/The hashes differ/)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Restore entry 200' }));
    await screen.findByRole('heading', { name: 'Entry 200 has its original text back' });
    await user.click(screen.getByRole('button', { name: 'Verify the chain' }));
    await screen.findByRole('heading', { name: /The chain holds/ });
  });

  it('recalculates the hash while the text is edited, and leaves the log alone', async () => {
    const { user } = await open();
    const before = (await workspace.getState()).audit;
    await user.type(screen.getByRole('textbox', { name: 'The text that is hashed' }), ' ');
    expect(await screen.findByText(/Your edit changed \d+ digits out of 64/)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Undo my edit' }));
    expect(screen.queryByText(/Your edit changed/)).not.toBeInTheDocument();
    expect((await workspace.getState()).audit).toBe(before);
  });

  it('keeps the filters and the open entry in the URL', async () => {
    const { user, router } = await open();
    const table = await screen.findByRole('table');
    await user.selectOptions(
      screen.getByRole('combobox', { name: 'Filter by action' }),
      'member.added',
    );
    await vi.waitFor(() => expect(within(table).getAllByRole('row')).toHaveLength(8));
    await user.click(
      within(table).getByRole('button', { name: 'Added sol.marchetti@example.com' }),
    );
    const params = new URLSearchParams(router.state.location.search);
    expect(params.get('action')).toBe('member.added');
    expect(screen.getByRole('slider')).toHaveAttribute(
      'aria-valuetext',
      expect.stringContaining('Added sol.marchetti@example.com'),
    );
    expect(screen.getByRole('slider')).toHaveValue(params.get('entry'));

    await user.type(screen.getByRole('textbox', { name: 'Search the log' }), 'nothing like this');
    await user.click(await screen.findByRole('button', { name: 'Clear filters' }));
    expect(await screen.findByText(/^1 to 15 of/)).toBeInTheDocument();
  });
});
