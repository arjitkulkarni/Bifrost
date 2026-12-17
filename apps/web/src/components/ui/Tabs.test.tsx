import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { createMemoryRouter, RouterProvider, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { Tabs } from './Tabs';

const ITEMS = [
  { value: 'evidence', label: 'Evidence' },
  { value: 'impact', label: 'Impact' },
  { value: 'runs', label: 'Runs', disabled: true },
  { value: 'timeline', label: 'Timeline' },
] as const;

function Page() {
  return (
    <>
      <Tabs label="Sections" param="tab" items={ITEMS}>
        {(active) => <p>Panel {active}</p>}
      </Tabs>
      <output>{useLocation().search}</output>
    </>
  );
}

function renderAt(url: string) {
  const router = createMemoryRouter([{ path: '/', Component: Page }], { initialEntries: [url] });
  render(<RouterProvider router={router} />);
  return router;
}
const search = () => screen.getByRole('status').textContent;

describe('Tabs with a URL parameter', () => {
  it('opens the tab named in the URL', () => {
    renderAt('/?tab=impact');
    expect(screen.getByRole('tab', { name: 'Impact' })).toHaveAttribute('aria-selected', 'true');
    expect(screen.getByRole('tabpanel', { name: 'Impact' })).toHaveTextContent('Panel impact');
  });

  it('falls back to the first tab for an unknown or disabled value', () => {
    renderAt('/?tab=runs');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel evidence');
  });

  it('writes the choice to the URL, keeps other parameters, and adds no history entry', async () => {
    const user = userEvent.setup();
    const router = renderAt('/?q=user');
    await user.click(screen.getByRole('tab', { name: 'Timeline' }));
    expect(search()).toBe('?q=user&tab=timeline');
    expect(router.state.historyAction).toBe('REPLACE');

    // The default tab is the clean URL.
    await user.click(screen.getByRole('tab', { name: 'Evidence' }));
    expect(search()).toBe('?q=user');
  });

  it('moves with the arrow keys, skips disabled tabs and wraps around', async () => {
    const user = userEvent.setup();
    renderAt('/?tab=impact');
    await user.tab();
    expect(screen.getByRole('tab', { name: 'Impact' })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Timeline' })).toHaveFocus();
    expect(search()).toBe('?tab=timeline');
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('tab', { name: 'Evidence' })).toHaveFocus();
    await user.keyboard('{End}');
    expect(screen.getByRole('tabpanel')).toHaveTextContent('Panel timeline');
  });
});
