import { screen, waitFor, within } from '@testing-library/react';
import { beforeEach, describe, expect, it } from 'vitest';
import { workspace } from '@/data/workspace';
import { openReports, visit } from '../pulls/testing';
import { splitQueue, stuckBecause } from './queue';

beforeEach(() => workspace.reset());

describe('the queue', () => {
  it('separates what a reviewer can move from what waits on someone else', async () => {
    const { mine, others } = splitQueue([...(await openReports()).values()]);
    const numbers = (list: typeof mine) =>
      list.map((r) => r.pullRequest.number).sort((a, b) => a - b);
    expect(numbers(mine)).toEqual([45, 58, 99, 184, 186, 208]);
    expect(numbers(others)).toEqual([77, 97, 131, 312]);
  });

  it('says in one line why each pull request is stuck', async () => {
    const reports = await openReports();
    expect(stuckBecause(reports.get(184)!)).toBe('customer-web still reads user.name');
    expect(stuckBecause(reports.get(186)!)).toBe('1 approval still needed');
    expect(stuckBecause(reports.get(208)!)).toMatch(/^Tobias Okafor approved [0-9a-f]{7}, then/);
    expect(stuckBecause(reports.get(312)!)).toMatch(/^Ines Carvalho asked for changes\. /);
    expect(stuckBecause(reports.get(97)!)).toBe('Approved by Tobias Okafor. It can be merged.');
  });
});

describe('OverviewPage', () => {
  it('opens one entry at a time and remembers it in the URL', async () => {
    const { router, user } = visit('/app');
    const queue = within(await screen.findByRole('region', { name: 'Waiting for you' }));
    const first = queue.getByRole('button', { name: /Rename name to fullName/ });
    expect(first).toHaveAttribute('aria-expanded', 'true');

    const refund = queue.getByRole('button', { name: /Show the refund state/ });
    await user.click(refund);
    await waitFor(() => expect(refund).toHaveAttribute('aria-expanded', 'true'));
    expect(first).toHaveAttribute('aria-expanded', 'false');
    expect(router.state.location.search).toMatch(/^\?pr=/);
    expect(queue.getByRole('link', { name: 'Review and approve' })).toHaveAttribute(
      'href',
      expect.stringMatching(/\?tab=approvals$/),
    );
  });

  it('leads from a citation to the evidence inside the report', async () => {
    const { router, user } = visit('/app');
    await user.click(await screen.findByRole('link', { name: /^Evidence E-001/ }));
    expect(router.state.location.pathname).toMatch(/^\/app\/pull-requests\/[a-f0-9]+$/);
    expect(router.state.location.search).toBe('?tab=evidence&evidence=E-001');
  });
});
