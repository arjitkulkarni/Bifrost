import { useId, useState, type FormEvent } from 'react';
import { CircleAlert } from 'lucide-react';
import { toast } from 'sonner';
import type { ApprovalAction } from '@bifrost/shared';
import { Button, ConfirmDialog, Field, Textarea } from '@/components/ui';
import { isConflict, useActingUser, useCreateApproval, useIsLive } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { errorMessage, fieldErrorsOf } from '@/lib/api';
import { shortSha } from '@/lib/format';
import { Choice } from '../Choice';
import { reviewOptions, standingReviews, type ReviewOption } from './reviewOptions';
import { decisionOf } from './verdict';

const MIN_COMMENT = 3;
const MAX_COMMENT = 2_000;

export interface ApprovalFormProps {
  report: PullRequestReport;
  /** Something changed while the person was deciding, so nothing was recorded. */
  onOvertaken: (what: string) => void;
}

/** Records what a person says about one commit: exactly the one they were looking at. */
export function ApprovalForm({ report, onOvertaken }: ApprovalFormProps) {
  const actor = useActingUser();
  const isLive = useIsLive();
  const { id, headSha, author } = report.pullRequest;
  const create = useCreateApproval(id);
  const name = useId();
  // Undefined: nothing chosen yet, and then a plain approval is what most people came for.
  const [chosen, setChosen] = useState<ApprovalAction | null | undefined>(undefined);
  const [comment, setComment] = useState('');
  const [problem, setProblem] = useState<{
    at: 'choice' | 'comment' | 'form';
    text: string;
  } | null>(null);
  const [confirming, setConfirming] = useState(false);

  // The choice was made for the commit that was on screen. It must not slip to the next one.
  const [seen, setSeen] = useState(headSha);
  if (seen !== headSha) {
    setSeen(headSha);
    setConfirming(false);
    setProblem(null);
    setChosen(null);
  }

  const options = reviewOptions(report, actor, isLive);
  const open = options.filter((o) => o.barred === null);
  // Holding a change back has to be a deliberate choice, so only an approval is ever preselected.
  const option =
    chosen === null ? null : (open.find((o) => o.action === (chosen ?? 'approve')) ?? null);
  const needsComment = option !== null && option.action !== 'approve';
  const mine = standingReviews(report).find((a) => a.user.id === actor.id);

  const send = async (selected: ReviewOption) => {
    try {
      await create.mutateAsync({ action: selected.action, comment: comment.trim(), headSha });
    } catch (error) {
      if (!isConflict(error)) throw error;
      // The page shows the new state by now. Whoever still wants this has to choose it again.
      setChosen(null);
      onOvertaken(errorMessage(error));
      return;
    }
    setComment('');
    setChosen(undefined);
    toast.success(selected.done, { description: `Recorded as ${actor.name}.` });
  };

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const { currentTarget: form } = event;
    if (!option) {
      setProblem({ at: 'choice', text: 'Choose one of these reviews first.' });
      form.querySelector<HTMLElement>('input[type="radio"]:enabled')?.focus();
      return;
    }
    if (needsComment && comment.trim().length < MIN_COMMENT) {
      setProblem({ at: 'comment', text: 'Say why, in at least 3 characters.' });
      form.querySelector('textarea')?.focus();
      return;
    }
    setProblem(null);
    if (option.action === 'override_approve') setConfirming(true);
    else
      send(option).catch((error: unknown) => {
        const { comment: about } = fieldErrorsOf(error);
        setProblem(
          about ? { at: 'comment', text: about } : { at: 'form', text: errorMessage(error) },
        );
      });
  };

  const decision = decisionOf(report);
  return (
    <form
      noValidate
      onSubmit={submit}
      data-tour="review"
      className="rounded-lg border border-line bg-surface"
    >
      <fieldset aria-describedby={problem?.at === 'choice' ? `${name}-problem` : undefined}>
        <legend className="sr-only">Your review</legend>
        <div className="divide-y divide-line overflow-hidden rounded-t-lg border-b border-line">
          {options.map((o) => (
            <Choice
              key={o.action}
              name={name}
              value={o.action}
              title={o.label}
              checked={option?.action === o.action}
              disabled={o.barred !== null}
              onChange={() => {
                setChosen(o.action);
                setProblem(null);
              }}
            >
              {o.barred ?? o.effect}
            </Choice>
          ))}
        </div>
      </fieldset>
      <div className="space-y-4 p-4 sm:p-5">
        {problem?.at === 'choice' && <Problem id={`${name}-problem`}>{problem.text}</Problem>}
        {mine && (
          <p className="text-sm text-ink-4">
            You have reviewed this commit already. A new review replaces that one.
          </p>
        )}
        {author === actor.name && (
          <p className="text-sm text-ink-4">
            You seem to be the author of this change. You may review it yourself, and the review
            shows that it was you.
          </p>
        )}
        <Field
          label="Comment"
          optional={!needsComment}
          required={needsComment}
          error={problem?.at === 'comment' ? problem.text : undefined}
          hint={`Recorded for commit ${shortSha(headSha)} as ${actor.name}, ${actor.role}.`}
        >
          <Textarea
            rows={3}
            maxLength={MAX_COMMENT}
            value={comment}
            onChange={(e) => {
              setComment(e.target.value);
              setProblem(null);
            }}
          />
        </Field>
        {problem?.at === 'form' && <Problem>{`Nothing was recorded. ${problem.text}`}</Problem>}
        <Button
          type="submit"
          variant={option?.variant ?? 'primary'}
          disabled={open.length === 0}
          loading={create.isPending && !confirming}
        >
          {option?.submit ?? 'Record review'}
        </Button>
      </div>
      {option && (
        <ConfirmDialog
          open={confirming}
          onOpenChange={setConfirming}
          title={`Release ${shortSha(headSha)} against the decision?`}
          description={
            decision
              ? `${option.effect} The decision stays ${decision === 'BLOCKED' ? 'blocked' : 'incomplete'}, and your name, role and comment go into the audit log.`
              : `${option.effect} Your name, role and comment go into the audit log.`
          }
          confirmLabel={option.submit}
          onConfirm={() => send(option)}
        />
      )}
    </form>
  );
}

const Problem = ({ id, children }: { id?: string; children: string }) => (
  <p
    id={id}
    role="alert"
    className="flex gap-1.5 text-[0.8125rem] leading-5 text-danger-fg [overflow-wrap:anywhere]"
  >
    <CircleAlert aria-hidden className="mt-[3px] size-3.5 shrink-0" />
    {children}
  </p>
);
