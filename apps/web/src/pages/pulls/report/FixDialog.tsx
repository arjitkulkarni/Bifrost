import type { ReactNode } from 'react';
import { GitCommitHorizontal } from 'lucide-react';
import { Button, Dialog, DialogClose } from '@/components/ui';
import type { SuggestedFix } from '@/data/types';
import { useActingUser } from '@/data/hooks';
import { FileList } from './FileList';
import { Cited } from './links';

export interface FixDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The button that opens it, so that closing gives the focus back to that button. */
  trigger: ReactNode;
  fix: SuggestedFix;
  branch: string;
  busy: boolean;
  /** Null for somebody who may read the fix and not push it. */
  onPush: (() => void) | null;
}

/** What the prepared commit contains, before anybody pushes it. */
export function FixDialog({
  open,
  onOpenChange,
  trigger,
  fix,
  branch,
  busy,
  onPush,
}: FixDialogProps) {
  const actor = useActingUser();
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={trigger}
      title={fix.title}
      footer={
        <>
          <DialogClose>
            <Button>Close</Button>
          </DialogClose>
          {onPush && (
            <Button
              data-tour="push-read-fix"
              variant="primary"
              loading={busy}
              icon={<GitCommitHorizontal aria-hidden />}
              onClick={onPush}
            >
              Push fix and check again
            </Button>
          )}
        </>
      }
    >
      <p className="text-ink-4">
        <Cited evidence={[]}>{fix.description}</Cited>
      </p>
      <h3 className="mt-5 text-sm font-semibold">Commit to {branch}</h3>
      {/* Prose in a code face: it wraps between words, which a code block would not do. */}
      <p className="mt-2 rounded-md border border-line bg-surface-2 px-4 py-3 font-mono text-[0.8125rem] leading-6 whitespace-pre-wrap">
        {fix.commitMessage}
      </p>
      <div className="mt-3 rounded-md border border-line">
        <FileList files={fix.files} />
      </div>
      <p className="mt-4 text-sm text-ink-muted">
        The branch belongs to the sample workspace, so the commit is simulated.
        {onPush && ` It is recorded as ${actor.name}.`}
      </p>
    </Dialog>
  );
}
