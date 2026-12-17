/**
 * jsdom has no WebGL2, which makes it the natural place to test the path most people never see:
 * the static drawing, the keyboard list and the spoken summary.
 */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { StrictMode, useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { ImpactScene } from './ImpactScene';
import type { SceneEdge, SceneNode } from './types';

const nodes: SceneNode[] = [
  { id: 'page', label: 'Customer list', layer: 0, kind: 'component', status: 'failed' },
  { id: 'type', label: 'UserResponse', layer: 1, kind: 'contract' },
  { id: 'prod', label: 'customer-web', layer: 2, kind: 'environment' },
];
const edges: SceneEdge[] = [
  { from: 'page', to: 'type' },
  { from: 'prod', to: 'page' },
];

function Demo({ onSelect }: { onSelect?: (id: string | null) => void }) {
  const [origin, setOrigin] = useState<string | null>(null);
  return (
    <StrictMode>
      <ImpactScene
        nodes={nodes}
        edges={edges}
        origin={origin}
        onSelect={(id) => {
          setOrigin(id);
          onSelect?.(id);
        }}
        layers={['Web app', 'API', 'Production']}
        ariaLabel="Impact map"
      />
    </StrictMode>
  );
}

describe('ImpactScene without WebGL2', () => {
  it('draws the same graph as SVG', async () => {
    const { container } = render(<Demo />);
    await waitFor(() => expect(container.querySelector('svg[viewBox] path')).not.toBeNull());
    expect(screen.getByRole('img', { name: 'Impact map' })).toBeInTheDocument();
    expect(container.querySelector('canvas')).toBeNull();
  });

  it('is fully usable from the keyboard with one tab stop', async () => {
    const onSelect = vi.fn();
    const user = userEvent.setup();
    render(<Demo onSelect={onSelect} />);
    await user.tab();
    expect(screen.getByRole('button', { name: /Customer list/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('button', { name: /UserResponse/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenLastCalledWith('type');
    expect(screen.getByRole('button', { name: /UserResponse/ })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await user.keyboard('{Escape}');
    expect(onSelect).toHaveBeenLastCalledWith(null);
    await user.tab();
    expect(document.body).toHaveFocus();
  });

  it('announces the impact in words', async () => {
    const user = userEvent.setup();
    const { container } = render(<Demo />);
    await user.click(screen.getByRole('button', { name: /UserResponse/ }));
    expect(container.querySelector('[aria-live="polite"]')).toHaveTextContent(
      'A change to UserResponse reaches 1 part: Customer list. Failed: Customer list. Crossing to production: blocked, so it does not reach customer-web.',
    );
  });
});
