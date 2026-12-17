import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { workspace } from '@/data/workspace';
import { visit } from './testing';

beforeEach(() => workspace.reset());

const rows = () => within(screen.getByRole('table')).getAllByRole('row').slice(1);

describe('PullRequestsPage', () => {
  it('starts with the open pull requests and keeps every filter in the URL', async () => {
    const { router, user } = visit('/app/pull-requests');
    await screen.findByRole('table');
    expect(rows()).toHaveLength(10);

    await user.selectOptions(screen.getByRole('combobox', { name: 'Decision' }), 'BLOCKED');
    await waitFor(() => expect(rows()).toHaveLength(4));
    await user.type(screen.getByRole('textbox', { name: 'Search pull requests' }), 'map renderer');
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(router.state.location.search).toBe('?decision=BLOCKED&q=map+renderer');

    await user.click(screen.getByRole('button', { name: 'Clear filters' }));
    await waitFor(() => expect(rows()).toHaveLength(10));
    expect(router.state.location.search).toBe('');
  });

  it('sorts by a column and turns the order round on the second click', async () => {
    const { router, user } = visit('/app/pull-requests');
    await screen.findByRole('table');
    const risk = () => screen.getByRole('button', { name: 'Risk' });
    await user.click(risk());
    await waitFor(() => expect(rows()[0]).toHaveTextContent('Store order amounts in minor units'));
    expect(screen.getByRole('columnheader', { name: 'Risk' })).toHaveAttribute(
      'aria-sort',
      'descending',
    );
    await user.click(risk());
    await waitFor(() => expect(router.state.location.search).toBe('?sort=risk&order=asc'));
  });

  it('goes back to the first page when a filter changes', async () => {
    const { router, user } = visit('/app/pull-requests?state=all&page=3');
    await screen.findByText(/Page 3 of/);
    await user.click(screen.getByRole('radio', { name: 'Merged' }));
    await screen.findByText(/Page 1 of/);
    expect(router.state.location.search).toBe('?state=merged');
  });

  it('offers a way out when nothing matches', async () => {
    const { user } = visit('/app/pull-requests?q=zzz');
    await screen.findByText('No pull request matches these filters');
    await user.click(screen.getAllByRole('button', { name: 'Clear filters' })[0]!);
    expect(await screen.findByRole('table')).toBeVisible();
  });
});
