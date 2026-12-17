import { useId, useRef, useState, type FormEvent } from 'react';
import { CircleAlert } from 'lucide-react';
import { toast } from 'sonner';
import { Button, Dialog, DialogClose, Field, Input } from '@/components/ui';
import { isConflict, useClosePullRequest } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { errorMessage, isApiError } from '@/lib/api';
import { Choice } from '../Choice';
import { decisionOf, isReady } from './verdict';

export type End = 'merged' | 'closed';

export interface EndDialogProps {
  report: PullRequestReport;
  /** What to choose to begin with, when the button that opened this already said it. */
  initial: End | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** A local repository reports nothing by itself, so a person says how the pull request ended. */
export function EndDialog({ report, initial, open, onOpenChange }: EndDialogProps) {
  const { id, number, headBranch, baseBranch, repoFullName } = report.pullRequest;
  const close = useClosePullRequest(id);
  const form = useId();
  const fields = useRef<HTMLFormElement>(null);
  const [end, setEnd] = useState(initial);
  const [ref, setRef] = useState(baseBranch);
  const [problem, setProblem] = useState<{ at: 'choice' | 'ref' | 'form'; text: string } | null>(
    null,
  );

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    // React also delivers the submit to the forms around the dialog.
    event.stopPropagation();
    if (close.isPending) return;
    if (!end) {
      setProblem({ at: 'choice', text: 'Choose how it ended.' });
      fields.current?.querySelector('input')?.focus();
      return;
    }
    const mergeRef = ref.trim();
    if (end === 'merged' && !mergeRef) {
      setProblem({ at: 'ref', text: 'Name the branch or commit that holds the merged result.' });
      fields.current?.querySelector<HTMLInputElement>('input[type="text"]')?.focus();
      return;
    }
    setProblem(null);
    try {
      await close.mutateAsync(end === 'merged' ? { merged: true, mergeRef } : { merged: false });
      onOpenChange(false);
      if (end === 'merged')
        toast.success(`#${number} is merged`, {
          description: 'Its release was created with the decision and approvals of this moment.',
        });
      else toast.success(`#${number} is closed`, { description: 'Nothing was released.' });
    } catch (error) {
      const text = errorMessage(error);
      if (isConflict(error)) {
        // Somebody was faster, or the repository is gone. The page behind this shows it by now.
        onOpenChange(false);
        toast.warning('Nothing was recorded', { description: text });
      } else {
        const isAboutRef = end === 'merged' && isApiError(error) && error.status === 422;
        setProblem({ at: isAboutRef ? 'ref' : 'form', text });
      }
    }
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => !close.isPending && onOpenChange(next)}
      title={`How did #${number} end?`}
      description={`${repoFullName} is a local repository, so nobody reports it.`}
      footer={
        <>
          <DialogClose>
            <Button disabled={close.isPending}>Cancel</Button>
          </DialogClose>
          <Button type="submit" form={form} variant="primary" loading={close.isPending}>
            {end === 'closed' ? 'Close without merging' : 'Record the merge'}
          </Button>
        </>
      }
    >
      <form ref={fields} id={form} noValidate onSubmit={(event) => void submit(event)}>
        <fieldset
          aria-describedby={problem?.at === 'choice' ? `${form}-problem` : undefined}
          className="divide-y divide-line overflow-hidden rounded-lg border border-line"
        >
          <legend className="sr-only">How it ended</legend>
          <Choice
            name={`${form}-end`}
            title="It was merged"
            checked={end === 'merged'}
            onChange={() => {
              setEnd('merged');
              setProblem(null);
            }}
          >
            Creates a release with the decision, the score and the approvals as they are now.
          </Choice>
          <Choice
            name={`${form}-end`}
            title="It was closed without merging"
            checked={end === 'closed'}
            onChange={() => {
              setEnd('closed');
              setProblem(null);
            }}
          >
            Releases nothing. The report stays in the list of closed pull requests.
          </Choice>
        </fieldset>
        {end === 'merged' && (
          <Field
            className="mt-5"
            label="Branch or commit that holds the merged result"
            error={problem?.at === 'ref' ? problem.text : undefined}
            hint={`Merge it in the repository first. The commit this points to is stored with the release.`}
          >
            <Input
              type="text"
              value={ref}
              autoComplete="off"
              spellCheck={false}
              maxLength={250}
              className="font-mono"
              onChange={(e) => {
                setRef(e.target.value);
                setProblem(null);
              }}
            />
          </Field>
        )}
        <Consequences report={report} end={end} />
        {problem && problem.at !== 'ref' && (
          <p
            id={`${form}-problem`}
            role="alert"
            className="mt-4 flex gap-1.5 text-sm text-danger-fg"
          >
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0" />
            {problem.text}
          </p>
        )}
        <p className="mt-5 text-sm text-ink-muted">
          This cannot be taken back
          {end === 'closed' ? (
            <>
              . To go on with <code className="text-[0.9em] break-words">{headBranch}</code>,
              analyse the branch again, which starts a new pull request.
            </>
          ) : (
            '.'
          )}
        </p>
      </form>
    </Dialog>
  );
}

/** What a person should know before they do it. Nothing here keeps them from it. */
function Consequences({ report, end }: { report: PullRequestReport; end: End | null }) {
  const { approvalState, progress } = report;
  const decision = decisionOf(report);
  const notes = [
    ...(progress && end ? ['The checks that are running are stopped.'] : []),
    ...(end === 'merged' && !approvalState.approvedForRelease
      ? [
          decision === null
            ? 'There is no decision for this commit yet. The release will be recorded without one.'
            : isReady(decision)
              ? 'Nobody has approved this commit as the policy asks. The release will say so.'
              : `The decision is ${decision === 'BLOCKED' ? 'blocked' : 'incomplete'} and no override covers it. The release will say so.`,
        ]
      : []),
  ];
  return notes.map((note) => (
    <p key={note} className="mt-4 flex gap-2 text-sm text-ink-3">
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning-fg" />
      {note}
    </p>
  ));
}
