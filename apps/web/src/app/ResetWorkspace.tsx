import { toast } from 'sonner';
import { ConfirmDialog } from '@/components/ui';
import { useResetWorkspace } from '@/data/hooks';

/** Its own chunk: the shell should not wait for the sample data just to draw its frame. */
export default function ResetWorkspace() {
  const reset = useResetWorkspace();
  return (
    <ConfirmDialog
      trigger={
        <button
          type="button"
          className="font-medium text-ink-3 underline-offset-4 hover:text-ink hover:underline"
        >
          Reset sample data
        </button>
      }
      title="Reset the sample workspace?"
      description="This removes every change made in this browser, such as approvals, policy edits, webhooks and recorded outcomes, and loads fresh sample data. It cannot be undone. Your account is not affected."
      confirmLabel="Reset sample data"
      onConfirm={async () => {
        await reset.mutateAsync();
        toast.success('Sample data reset');
      }}
    />
  );
}
