import { screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { CANONICAL_PULL_REQUEST_ID } from '@/data/hooks';
import { configureWorkspace, workspace } from '@/data/workspace';
import { visit } from './testing';

const REPORT = `/app/pull-requests/${CANONICAL_PULL_REQUEST_ID}`;
const decision = () => screen.findByRole('region', { name: 'Decision' });

beforeEach(() => workspace.reset());
afterEach(() => configureWorkspace({ runStepMs: 0 }));

describe('PullRequestPage', () => {
  it('goes from blocked to ready to approved', async () => {
    configureWorkspace({ runStepMs: 15 });
    const { user } = visit(REPORT);
    const panel = within(await decision());
    expect(
      panel.getByRole('heading', { name: 'customer-web still reads user.name' }),
    ).toBeVisible();

    await user.click(panel.getByRole('button', { name: 'Push fix and check again' }));
    await panel.findByRole('heading', { name: /^Checking commit/ });
    // While checks are out, nothing on the page may read like a decision.
    expect(panel.getByText(/^Validation in progress/)).toBeInTheDocument();
    expect(panel.getByText('risk so far')).toBeInTheDocument();

    await panel.findByRole('heading', { name: 'All 5 required checks passed' }, { timeout: 4000 });
    expect(panel.getByText(/was blocked at 41\.1/)).toBeInTheDocument();

    await user.click(panel.getByRole('link', { name: 'Review and approve' }));
    await user.click(await screen.findByRole('button', { name: 'Record approval' }));
    await panel.findByText('Approved for release');
    // Holding the change back again must be a deliberate choice, not the next click.
    for (const radio of screen.getAllByRole('radio')) expect(radio).not.toBeChecked();
  });

  it('opens the evidence behind a citation', async () => {
    const { router, user } = visit(`${REPORT}?tab=explanation`);
    const panel = within(await screen.findByRole('tabpanel', { name: 'Explanation' }));
    await user.click(panel.getAllByRole('link', { name: /^Evidence E-001, failed/ })[0]!);
    expect(router.state.location.search).toBe('?tab=evidence&evidence=E-001');
    const record = await screen.findByRole('button', {
      name: /customer-web still reads user.name/,
    });
    expect(record).toHaveAttribute('aria-expanded', 'true');
    await waitFor(() => expect(record).toHaveFocus());
  });

  it('keeps a check without a result apart from a passed one', async () => {
    const { user } = visit(`${REPORT}?tab=evidence`);
    const filter = await screen.findByRole('radio', { name: /^No result/ });
    await user.click(filter);
    const rows = screen.getAllByRole('button', { name: /E-\d{3}/ });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toHaveTextContent('Not run');
  });

  it('asks for a reason before a commit is held back', async () => {
    const { user } = visit(`${REPORT}?tab=approvals`);
    await user.click(await screen.findByRole('radio', { name: /^Block/ }));
    await user.click(screen.getByRole('button', { name: 'Block this commit' }));
    expect(screen.getByText('Say why, in at least 3 characters.')).toBeVisible();
    await user.type(
      screen.getByRole('textbox', { name: /Comment/ }),
      'Wait for the freeze to end.',
    );
    await user.click(screen.getByRole('button', { name: 'Block this commit' }));
    await within(await decision()).findByText(/blocked this commit$/);
  });

  it('moves to the field that still needs an answer', async () => {
    const { user } = visit(`${REPORT}?tab=approvals`);
    await user.click(await screen.findByRole('button', { name: 'Record review' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Choose one of these reviews first.');
    expect(screen.getAllByRole('radio').find((r) => !r.hasAttribute('disabled'))).toHaveFocus();
    await user.click(screen.getByRole('radio', { name: /^Block/ }));
    await user.click(screen.getByRole('button', { name: 'Block this commit' }));
    expect(screen.getByRole('textbox', { name: /Comment/ })).toHaveFocus();
  });

  it('changes the decision when a result is set by hand, and back', async () => {
    const { user } = visit(`${REPORT}?tab=evidence&evidence=E-001`);
    const panel = within(await decision());
    const result = await screen.findByRole('combobox', { name: /result/i });
    await user.selectOptions(result, 'passed');
    // The result is counted, but the page never says that the check itself passed.
    await panel.findByRole('heading', {
      name: '1 of 5 required results was set to passed by hand',
    });
    expect(panel.queryByText(/required checks passed/)).not.toBeInTheDocument();
    expect(panel.getByRole('link', { name: /passed, set by hand$/ })).toBeVisible();
    await user.selectOptions(await screen.findByRole('combobox', { name: /result/i }), 'failed');
    await panel.findByRole('heading', { name: 'customer-web still reads user.name' });
  });

  it('says so when the pull request does not exist', async () => {
    visit('/app/pull-requests/nope');
    await screen.findByText('There is no pull request at this address');
    expect(screen.getByRole('link', { name: 'See all pull requests' })).toBeVisible();
  });
});
