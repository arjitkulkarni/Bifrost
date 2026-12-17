import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { RouterProvider, createMemoryRouter } from 'react-router';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { RISK_FACTOR_KEYS } from '@/data/policy';
import { planBlast } from '@/scene/graph';
import { ALL_ITEMS, countOf } from './built/inventory';
import { EDGES, NODES, RUNS, nodesFor } from './hero/runs';
import { PLAIN_CHECKS } from './plain';
import LandingPage from './LandingPage';
import {
  CHECKS,
  LESSONS,
  START,
  assess,
  plainReasons,
  recorded,
  withWeight,
} from './playground/model';
import { RESULTS } from './recorded';
import { SECTION_IDS, loadAllSections } from './sections';
import { ENTRIES, firstBroken, resealAt, sealAll } from './why/chain';

beforeAll(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});

function renderPage(url = '/') {
  const router = createMemoryRouter([{ path: '/', Component: LandingPage }], {
    initialEntries: [url],
  });
  render(<RouterProvider router={router} />);
  return router;
}

describe('hero examples', () => {
  it('shows one example for each decision', () => {
    const gates = RUNS.map((run) => planBlast(nodesFor(run), EDGES, run.origin).gate);
    expect(gates).toEqual(['blocked', 'warning', 'ready', 'incomplete']);
    expect(RUNS.map((run) => run.decision)).toEqual([
      'BLOCKED',
      'READY_WITH_WARNINGS',
      'READY',
      'INCOMPLETE',
    ]);
  });

  it('only gives results to parts that the change really reaches', () => {
    for (const run of RUNS) {
      const { hops } = planBlast(nodesFor(run), EDGES, run.origin);
      for (const id of Object.keys(run.outcomes))
        expect(hops.has(id), `${run.label}: ${id}`).toBe(true);
    }
    const ids = new Set(NODES.map((n) => n.id));
    for (const e of EDGES) expect(ids.has(e.from) && ids.has(e.to)).toBe(true);
  });
});

describe('playground', () => {
  it('scores both recorded commits as the API did', () => {
    for (const [version, run] of [
      ['renamed', RUNS[0]!],
      ['both', RUNS[1]!],
    ] as const) {
      const { decision, score } = assess(recorded(version));
      expect({ decision, score }).toEqual({ decision: run.decision, score: run.score });
    }
  });

  it('keeps the weights at 100% whatever is moved', () => {
    let weights = START.weights;
    for (const key of RISK_FACTOR_KEYS) {
      for (const value of [0, 0.6, 1]) {
        weights = withWeight(weights, key, value);
        expect(weights[key]).toBeCloseTo(value);
        expect(Object.values(weights).reduce((a, b) => a + b)).toBeCloseTo(1);
        expect(Math.min(...Object.values(weights))).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it('has an example that reaches each lesson, and starts with none reached', () => {
    for (const lesson of LESSONS) {
      expect(lesson.found(assess(lesson.example), lesson.example), lesson.id).toBe(true);
      expect(lesson.found(assess(START), START), lesson.id).toBe(false);
    }
  });
});

describe('plain words', () => {
  it('has a sentence for every recorded result', () => {
    for (const r of RESULTS)
      for (const [mark] of [r.renamed, r.both])
        expect(PLAIN_CHECKS[r.id]?.says[mark], `${r.id} ${mark}`).toBeTruthy();
  });

  it('gives the reason that the engine decided on, whatever one check says', () => {
    const passed = LESSONS.find((l) => l.id === 'ready')!.example;
    const expected = {
      BLOCKED: /failed|nothing goes out/,
      INCOMPLETE: /has no result, so nobody knows/,
      READY_WITH_WARNINGS: /worth a look|asks you to be careful/,
      READY: /^Nothing failed/,
    };
    for (const check of CHECKS) {
      for (const mark of ['passed', check.required ? 'failed' : 'warning', 'unknown'] as const) {
        const outcomes = { ...passed.outcomes, [check.id]: mark };
        const result = assess({ ...passed, outcomes });
        expect(plainReasons(result, outcomes)[0], `${check.id} ${mark}`).toMatch(
          expected[result.decision],
        );
      }
    }
  });
});

describe('audit chain demo', () => {
  it('moves the break to the next entry when a changed one is sealed again', async () => {
    const chain = await sealAll(ENTRIES);
    expect(await firstBroken(chain)).toBe(-1);
    let edited = chain.map((e, i) => (i === 1 ? { ...e, text: 'nothing happened' } : e));
    expect(await firstBroken(edited)).toBe(1);
    edited = await resealAt(edited, 1);
    expect(await firstBroken(edited)).toBe(2);
    edited = await resealAt(await resealAt(edited, 2), 3);
    expect(await firstBroken(edited)).toBe(-1);
    expect(edited.at(-1)!.hash).not.toBe(chain.at(-1)!.hash);
  });
});

describe('landing page', () => {
  it('has one h1 and every section heading before any lazy part has loaded', () => {
    renderPage();
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 2 })).toHaveLength(SECTION_IDS.length + 1);
  });

  it('tells the first half without technical words, except where it says so', async () => {
    renderPage();
    await loadAllSections();
    const jargon =
      /\b(API|endpoint|repositor(y|ies)|pull request|pipeline|commit|contract|schema|migration|undefined|fullName|runner|regression|acme\/)/i;
    for (const name of [/See what a change/, /Every test passed/, /How it gets/, /Your turn/]) {
      const section = await screen.findByRole('region', { name });
      await waitFor(() => expect(section.textContent!.length).toBeGreaterThan(400));
      const told = section.cloneNode(true) as HTMLElement;
      for (const record of told.querySelectorAll('details')) record.remove();
      expect(told.textContent!.match(jargon)?.[0], String(name)).toBeUndefined();
    }
  });

  it('ends with the way in and says that it is not an official product', async () => {
    renderPage();
    await loadAllSections();
    expect(await screen.findByRole('heading', { name: /See it for yourself/ })).toBeInTheDocument();
    const footer = await screen.findByRole('contentinfo');
    expect(within(footer).getByText(/not an official Frigga product/)).toBeInTheDocument();
  });

  it('gives the focus back to the menu button when Escape closes the page menu', async () => {
    renderPage();
    const button = screen.getByRole('button', { name: 'Open menu' });
    await userEvent.click(button);
    const menu = screen.getByRole('navigation', { name: 'Page menu' });
    within(menu).getByRole('link', { name: 'What is built' }).focus();
    await userEvent.keyboard('{Escape}');
    expect(menu).not.toBeVisible();
    expect(button).toHaveFocus();
  });

  it('reads out what a change reaches', async () => {
    renderPage();
    await userEvent.click(screen.getByRole('button', { name: /Add an outside tool/ }));
    const hero = screen.getByRole('region', { name: /See what a change/ });
    expect(within(hero).getByText('Automatic tests: no result')).toBeInTheDocument();
    expect(within(hero).getAllByText('Incomplete').length).toBeGreaterThan(0);
  });

  it('breaks the customer page while both pipelines stay green', async () => {
    renderPage();
    await loadAllSections();
    const section = await screen.findByRole('region', { name: /Every test passed/ });
    // The page opens on the commit that breaks it.
    const nameless = () => within(section).queryAllByRole('button', { name: /without a name/ });
    await waitFor(() => expect(nameless().length).toBeGreaterThan(0));
    await userEvent.click(within(section).getByRole('radio', { name: /The fix/ }));
    expect(nameless()).toHaveLength(0);
  });

  it('loses the whole page when a nameless person is opened, and gets it back', async () => {
    renderPage();
    await loadAllSections();
    const section = await screen.findByRole('region', { name: /Every test passed/ });
    await userEvent.click(await within(section).findByRole('button', { name: /^Person 2/ }));
    expect(within(section).getByText(/^TypeError: /)).toBeInTheDocument();
    const reload = within(section).getByRole('button', { name: 'Reload the page' });
    expect(reload).toHaveFocus();
    await userEvent.click(reload);
    expect(within(section).queryByText(/^TypeError: /)).not.toBeInTheDocument();
    // The switch below the page changes the commit for the whole section.
    await userEvent.click(within(section).getByRole('button', { name: 'Fixed' }));
    expect(within(section).getByRole('radio', { name: /The fix/ })).toBeChecked();
    await userEvent.click(within(section).getByRole('button', { name: 'Alan Turing' }));
    expect(within(section).getByText('alan@example.com')).toBeInTheDocument();
  });

  it('never turns a missing check into a pass', async () => {
    renderPage();
    await loadAllSections();
    const section = await screen.findByRole('region', { name: /Your turn/ });
    const pick = async (label: string, result: string) => {
      const group = await within(section).findByRole('group', { name: `Result of ${label}` });
      await userEvent.click(within(group).getByRole('radio', { name: result }));
    };
    for (const check of CHECKS) await pick(PLAIN_CHECKS[check.id]!.name, 'Passed');
    expect(within(section).getAllByText('Ready').length).toBeGreaterThan(0);
    await pick('Automatic tests', 'No result');
    expect(within(section).queryByText('Ready')).not.toBeInTheDocument();
    expect(within(section).getAllByText('Incomplete').length).toBeGreaterThan(0);
  });

  it('filters the inventory through the URL', async () => {
    const router = renderPage('/?status=untried');
    await loadAllSections();
    const section = await screen.findByRole('region', { name: /What is built/ });
    await waitFor(() =>
      expect(within(section).getAllByRole('listitem')).toHaveLength(countOf('untried')),
    );
    await userEvent.click(within(section).getByRole('button', { name: 'Show all parts' }));
    expect(within(section).getAllByRole('listitem')).toHaveLength(ALL_ITEMS.length);
    expect(router.state.location.search).toBe('');
  });
});
