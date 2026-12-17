import { QueryClientProvider } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/lib/queryClient';
import { workspace } from '@/data/workspace';
import ProjectPage from './ProjectPage';

async function open(query: string) {
  const { projects } = await workspace.getState();
  const project = projects.find((p) => p.name === 'Customer platform')!;
  const router = createMemoryRouter(
    [
      { path: '/app/projects/:id', Component: ProjectPage },
      { path: '/app/projects', element: <p>All projects</p> },
    ],
    { initialEntries: [`/app/projects/${project.id}${query}`] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await screen.findByRole('heading', { level: 1, name: 'Customer platform' });
  return { router, user: userEvent.setup(), id: project.id };
}

const savedPolicy = async (id: string) =>
  (await workspace.getState()).projects.find((p) => p.id === id)!.policy;

beforeEach(() => workspace.reset());

describe('ProjectPage', () => {
  it('previews a policy on the open pull requests before anything is saved', async () => {
    const { user, id } = await open('?tab=policy');
    const before = await savedPolicy(id);
    const gate = await screen.findByRole('switch', { name: /API contract/ });
    await user.click(gate);
    const changed = await screen.findAllByText(/1 of 4 open pull requests would change decision/);
    expect(changed.length).toBeGreaterThan(0);
    expect(await savedPolicy(id)).toEqual(before);

    await user.click(screen.getByRole('button', { name: /^Save/ }));
    await expect.poll(async () => (await savedPolicy(id)).version).not.toBe(before.version);
  });

  it('keeps the weights at 100% when one of them moves', async () => {
    await open('?tab=policy');
    const contract = await screen.findByRole('slider', { name: 'Contract risk weight' });
    fireEvent.change(contract, { target: { value: '60' } });
    const weights = screen
      .getAllByRole('slider', { name: /weight$/ })
      .map((s) => Number((s as HTMLInputElement).value));
    expect(weights[0]).toBe(60);
    expect(weights.reduce((a, b) => a + b)).toBe(100);
  });

  it('asks before an unsaved policy is thrown away', async () => {
    const { router, user } = await open('?tab=policy');
    await user.click(await screen.findByRole('switch', { name: /API contract/ }));
    void router.navigate('/app/projects');
    const dialog = within(
      await screen.findByRole('alertdialog').catch(() => screen.findByRole('dialog')),
    );
    await user.click(dialog.getByRole('button', { name: /Keep editing/ }));
    expect(router.state.location.search).toBe('?tab=policy');
  });

  it('keeps every click when kinds are switched off quickly', async () => {
    const { router } = await open('?view=table');
    const kinds = within(await screen.findByRole('group', { name: 'Kinds of part to show' }));
    const shown = kinds.getAllByRole('checkbox').filter((c) => (c as HTMLInputElement).checked);
    expect(shown.length).toBeGreaterThan(2);
    // In one act, so that nothing is drawn between the clicks.
    act(() => shown.forEach((box) => box.click()));
    await waitFor(() => shown.forEach((box) => expect(box).not.toBeChecked()));
    expect(router.state.location.search).toContain(
      'hide=module%2Cendpoint%2Ccollection%2Cmigration',
    );
  });

  it('shows what depends on the part named in the URL', async () => {
    const { router, user } = await open('?view=table');
    const row = await screen.findByRole('row', { name: /User\.ts/ });
    await user.click(within(row).getByRole('button', { name: /User\.ts/ }));
    expect(router.state.location.search).toContain('node=');
    expect(await screen.findByText(/10 parts/)).toBeInTheDocument();
  });
});
