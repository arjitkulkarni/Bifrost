import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';

describe('Button', () => {
  it('ignores clicks and submits while loading, without losing focus', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault());
    const form = (loading: boolean) => (
      <form onSubmit={onSubmit}>
        <input aria-label="Name" />
        <Button type="submit" loading={loading}>
          Save
        </Button>
      </form>
    );
    const { rerender } = render(form(false));
    const button = screen.getByRole('button', { name: 'Save' });
    await user.click(button);
    expect(onSubmit).toHaveBeenCalledTimes(1);

    rerender(form(true));
    expect(button).toHaveFocus();
    await user.click(button);
    await user.type(screen.getByLabelText('Name'), '{Enter}');
    expect(onSubmit).toHaveBeenCalledTimes(1);
  });

  it('asChild keeps the child element, its own handler and its class', async () => {
    const user = userEvent.setup();
    const calls: string[] = [];
    render(
      <Button asChild variant="primary" onClick={() => calls.push('button')}>
        <a href="#target" className="custom" onClick={() => calls.push('child')}>
          Open
        </a>
      </Button>,
    );
    const link = screen.getByRole('link', { name: 'Open' });
    expect(link).toHaveClass('custom', 'text-on-accent');
    await user.click(link);
    expect(calls).toEqual(['child', 'button']);
  });
});
