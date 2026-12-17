import { QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { beforeEach, describe, expect, it } from 'vitest';
import { createQueryClient } from '@/lib/queryClient';
import { workspace } from '@/data/workspace';
import ReleasesPage from '../releases/ReleasesPage';
import AnalyticsPage from './AnalyticsPage';

async function open(path: string) {
  const router = createMemoryRouter(
    [
      { path: '/app/analytics', Component: AnalyticsPage },
      { path: '/app/releases', Component: ReleasesPage },
      { path: '/app/pull-requests/:id', element: <p>The pull request</p> },
    ],
    { initialEntries: [path] },
  );
  render(
    <QueryClientProvider client={createQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, user: userEvent.setup() };
}

const calibration = () => screen.findByRole('region', { name: /riskier releases fail more/ });

beforeEach(() => workspace.reset());

describe('AnalyticsPage', () => {
  it('answers the calibration question and says how thin the evidence is', async () => {
    const { user } = await open('/app/analytics');
    const region = within(await calibration());
    expect(region.getByText(/3 of 5 releases above low risk failed/)).toBeInTheDocument();
    expect(region.getByText(/5 outcomes above low risk is a small sample/)).toBeInTheDocument();
    expect(region.getByText(/not evidence that the score predicts/)).toBeInTheDocument();

    await user.click(region.getByRole('radio', { name: 'Table' }));
    const high = region.getByRole('row', { name: /^High/ });
    expect(
      within(high)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    ).toEqual(['High', '2', '2', '1', '50%', '9% to 91%']);
  });

  it('does not claim an answer when a window has too little data', async () => {
    const { router } = await open('/app/analytics?days=7');
    expect(await screen.findByText('There is not enough data to say.')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?days=7');
  });

  it('reads releases with the arrow keys and opens one with Enter', async () => {
    const { router, user } = await open('/app/analytics');
    const chart = within(await calibration()).getByRole('group', { name: /Releases by risk/ });
    chart.focus();
    await user.keyboard('{End}');
    expect(chart).toHaveTextContent(/score 66\.5, high risk/);
    await user.keyboard('{Enter}');
    expect(router.state.location.pathname).toMatch(/^\/app\/pull-requests\/[0-9a-f]{24}$/);
  });

  it('counts an outcome as soon as it is recorded', async () => {
    const { router, user } = await open('/app/releases?outcome=pending');
    const buttons = await screen.findAllByRole('button', { name: /^Record outcome/ });
    expect(buttons).toHaveLength(4);
    // The oldest waiting release merged at moderate risk.
    await user.click(buttons.at(-1)!);
    const dialog = within(await screen.findByRole('dialog'));
    await user.click(dialog.getByRole('button', { name: 'Record outcome' }));
    expect(dialog.getByRole('alert')).toHaveTextContent('Choose how the release went.');
    expect(dialog.getByRole('radio', { name: /^Healthy/ })).toHaveFocus();

    await user.click(dialog.getByRole('radio', { name: /^Incident/ }));
    await user.type(dialog.getByRole('textbox', { name: /Incident link/ }), 'status page');
    await user.click(dialog.getByRole('button', { name: 'Record outcome' }));
    expect(dialog.getByText(/Start the link with http/)).toBeInTheDocument();

    const link = dialog.getByRole('textbox', { name: /Incident link/ });
    expect(link).toHaveFocus();
    await user.clear(link);
    await user.type(link, 'https://status.example.com/42');
    await user.click(dialog.getByRole('button', { name: 'Record outcome' }));
    await expect.poll(() => screen.queryByRole('dialog')).toBeNull();
    // The release is no longer waiting, so the button that opened the dialog is gone.
    await waitFor(() =>
      expect(screen.getByRole('region', { name: 'Matching releases' })).toHaveFocus(),
    );

    await router.navigate('/app/analytics');
    expect(await screen.findByText(/4 of 6 releases above low risk failed/)).toBeInTheDocument();
  });
});
