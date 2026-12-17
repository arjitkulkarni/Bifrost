import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { Button } from './Button';
import { ConfirmDialog } from './ConfirmDialog';
import { Dialog, DialogClose } from './Dialog';
import { Field } from './Field';
import { Input } from './Input';

describe('Dialog', () => {
  const renderDialog = () =>
    render(
      <>
        <Dialog
          title="Connect a webhook"
          description="Events are posted as JSON."
          trigger={<Button>Open</Button>}
          footer={
            <DialogClose>
              <Button>Cancel</Button>
            </DialogClose>
          }
        >
          <Field label="URL">
            <Input />
          </Field>
        </Dialog>
        <button type="button">Behind</button>
      </>,
    );

  it('focuses the first control, keeps Tab inside, and returns focus on Escape', async () => {
    const user = userEvent.setup();
    renderDialog();
    const trigger = screen.getByRole('button', { name: 'Open' });
    await user.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'Connect a webhook' });
    expect(dialog).toHaveAccessibleDescription('Events are posted as JSON.');
    await waitFor(() => expect(screen.getByLabelText('URL')).toHaveFocus());

    for (let i = 0; i < 6; i++) {
      await user.tab();
      expect(dialog).toContainElement(document.activeElement as HTMLElement);
    }

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
  });
});

describe('a dialog opened from state, without a trigger', () => {
  it('returns focus to the control that opened it', async () => {
    function Demo() {
      const [open, setOpen] = useState(false);
      const [asking, setAsking] = useState(false);
      return (
        <>
          <button onClick={() => setOpen(true)}>Edit</button>
          <button onClick={() => setAsking(true)}>Delete</button>
          <Dialog open={open} onOpenChange={setOpen} title="Edit the webhook" />
          <ConfirmDialog
            open={asking}
            onOpenChange={setAsking}
            title="Delete the webhook?"
            description="This cannot be undone."
            confirmLabel="Delete webhook"
            onConfirm={() => undefined}
          />
        </>
      );
    }
    const user = userEvent.setup();
    render(<Demo />);
    for (const name of ['Edit', 'Delete']) {
      const opener = screen.getByRole('button', { name });
      await user.click(opener);
      await screen.findByRole(name === 'Edit' ? 'dialog' : 'alertdialog');
      await user.keyboard('{Escape}');
      await waitFor(() => expect(opener).toHaveFocus());
    }
  });
});

describe('ConfirmDialog', () => {
  it('starts on Cancel, stays open with the reason when the action fails, then closes', async () => {
    const user = userEvent.setup();
    const onConfirm = vi
      .fn<() => Promise<void>>()
      .mockRejectedValueOnce(new Error('The key is already revoked.'))
      .mockResolvedValueOnce();
    render(
      <ConfirmDialog
        trigger={<Button>Revoke</Button>}
        title="Revoke ci-nightly?"
        description="Requests using it will fail at once."
        confirmLabel="Revoke key"
        onConfirm={onConfirm}
      />,
    );
    await user.click(screen.getByRole('button', { name: 'Revoke' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus());

    await user.click(screen.getByRole('button', { name: 'Revoke key' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('The key is already revoked.');

    await user.click(screen.getByRole('button', { name: 'Revoke key' }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(onConfirm).toHaveBeenCalledTimes(2);
  });
});
