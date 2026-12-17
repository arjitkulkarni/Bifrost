import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { routes } from '@/app/router';
import { chooseSample } from '@/app/workspaceChoice';
import { derivePull } from '@/data/derive';
import { STORAGE_KEY } from '@/data/store';
import { configureWorkspace, workspace } from '@/data/workspace';
import { queryClient } from '@/lib/queryClient';
import { fakeApi } from '@/testing/live';
import { endTour, getTour, TOUR_IDS, TOUR_START, updateTour } from './session';
import { BLOCKED_PULL, chaptersOf, TOURS } from './steps';

/**
 * The tours press the buttons of the real pages, so these tests play them on the real pages. When a
 * button gets another name or a page loses a part, the tour stalls here and not in front of somebody.
 */

beforeEach(async () => {
  fakeApi();
  await workspace.reset();
});
afterEach(() => {
  endTour();
  chooseSample(false);
  queryClient.clear();
  configureWorkspace({ latencyMs: 0, runStepMs: 0 });
});

function open(url: string) {
  const router = createMemoryRouter(routes, { initialEntries: [url] });
  render(<RouterProvider router={router} />);
  return { router, user: userEvent.setup() };
}

const panel = () => screen.findByRole('region', { name: /, step \d+ of/ });
const finished = () =>
  waitFor(() => expect(getTour()?.finishedAt).toEqual(expect.any(Number)), { timeout: 30_000 });

describe('the plan', () => {
  it('begins where the link leads, and names every step once', () => {
    for (const id of TOUR_IDS) {
      const { steps } = TOURS[id];
      expect(steps[0]!.at).toBe(TOUR_START[id]);
      expect(new Set(steps.map((s) => s.id)).size).toBe(steps.length);
      expect(chaptersOf(TOURS[id]).flatMap((c) => c.steps)).toEqual(steps);
    }
  });

  it('says nothing about the blocked change that the sample does not show', async () => {
    const state = await workspace.getState();
    const { evidence, assessment } = derivePull(state, state.pulls[BLOCKED_PULL]!);
    expect(assessment.decision).toBe('BLOCKED');
    const tests = evidence.find((e) => e.category === 'tests')!;
    expect(tests.status).toBe('passed');
    expect(JSON.stringify(tests)).toContain('24');
  });
});

describe('playing', () => {
  it.each(TOUR_IDS)('%s reaches its receipt, and every step has really worked', async (id) => {
    open(`/tryme/${id}`);
    await panel();
    updateTour({ auto: true });
    await finished();

    const session = getTour()!;
    expect(session.proofs.map((p) => p.step)).toEqual(TOURS[id].steps.map((s) => s.id));

    const receipt = await screen.findByRole('dialog', { name: 'What just happened' });
    const { audit } = await workspace.getState();
    expect(
      await within(receipt).findByText(`All ${audit.length} entries were checked just now.`, {
        exact: false,
      }),
    ).toBeInTheDocument();
    for (const { text, entry } of session.proofs) {
      if (text) expect(receipt).toHaveTextContent(text);
      if (entry !== undefined) expect(entry).toBeGreaterThan(session.base);
    }
  });

  it('is in the hands of the visitor without autoplay', async () => {
    const { router, user } = open('/tryme/author');
    expect(await within(await panel()).findByText('Start with what is stuck')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/app');

    // The real button on the page counts as much as the one in the panel.
    await user.click(await screen.findByRole('link', { name: /Open the report/ }));
    const decision = await within(await panel()).findByText(
      'One answer, with the reason next to it',
    );
    expect(decision).toBeInTheDocument();
    expect(await within(await panel()).findByText(/Blocked before the merge/)).toBeInTheDocument();

    await user.click(within(await panel()).getByRole('button', { name: 'Back' }));
    expect(await within(await panel()).findByText('Start with what is stuck')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/app'));
  });

  it('offers the way back to somebody who has wandered off', async () => {
    const { router, user } = open('/tryme/lead');
    await within(await panel()).findByRole('button', { name: 'Next' });
    await user.click(within(await panel()).getByRole('button', { name: 'Next' }));
    await user.click(await within(await panel()).findByRole('button', { name: 'Next' }));
    await user.click(await within(await panel()).findByRole('button', { name: 'Next' }));
    await within(await panel()).findByRole('button', { name: 'Approve this commit' });

    await router.navigate('/app/analytics');
    await user.click(await within(await panel()).findByRole('button', { name: 'Take me back' }));
    await waitFor(() => expect(router.state.location.search).toBe('?tab=approvals'));
  });

  it('gives back what the visitor had changed before', async () => {
    const change = { version: 'kept by the visitor' };
    await workspace.transact((state) => ({
      state: { ...state, organization: { ...state.organization, name: change.version } },
      result: null,
    }));
    const before = localStorage.getItem(STORAGE_KEY);
    expect(before).toContain(change.version);

    const { user } = open('/tryme/author');
    await user.click(within(await panel()).getByRole('button', { name: 'Close the tour' }));
    expect((await workspace.getState()).organization.name).not.toBe(change.version);
    await user.click(await screen.findByRole('button', { name: 'Put it back' }));
    await waitFor(async () =>
      expect((await workspace.getState()).organization.name).toBe(change.version),
    );
    expect(getTour()).toBeNull();
  });
});

describe('/tryme', () => {
  it('shows the plan of the autopilot and starts every tour', async () => {
    open('/tryme');
    expect(
      await screen.findByRole('heading', { level: 1, name: /watch it stop a bad release/ }),
    ).toBeInTheDocument();
    for (const step of TOURS.autopilot.steps)
      expect(screen.getAllByText(step.title).length).toBeGreaterThan(0);
    const targets = screen.getAllByRole('link').map((a) => a.getAttribute('href'));
    for (const id of TOUR_IDS) expect(targets).toContain(`/tryme/${id}`);
  });

  it('is where an unknown tour leads', async () => {
    const { router } = open('/tryme/nothing');
    await screen.findByRole('heading', { level: 1, name: /watch it stop/ });
    expect(router.state.location.pathname).toBe('/tryme');
    expect(getTour()).toBeNull();
  });
});
