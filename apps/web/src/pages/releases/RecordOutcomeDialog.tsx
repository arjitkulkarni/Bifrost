import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { ReleaseDTO } from '@bifrost/shared';
import { Button, DecisionBadge, Dialog, Field, Input, Textarea } from '@/components/ui';
import { hasRole } from '@/data/actor';
import { useActingUser, useRecordOutcome } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/format';
import { useInvalidFocus } from '../settings/useInvalidFocus';
import { OUTCOMES, OUTCOME_LOOK, isFailure, type RecordableOutcome } from './outcomes';

const FORM = 'record-outcome';
const CHOICES = OUTCOMES.filter((o): o is RecordableOutcome => o !== 'pending');
const ICON_TONE: Record<RecordableOutcome, string> = {
  healthy: 'text-success-fg',
  degraded: 'text-warning-fg',
  incident: 'text-danger-fg',
  rolled_back: 'text-danger-fg',
};

interface RecordOutcomeDialogProps {
  /** The release to record, or null while the dialog is closed. */
  release: ReleaseDTO | null;
  onClose: () => void;
}

export function RecordOutcomeDialog({ release, onClose }: RecordOutcomeDialogProps) {
  // Remembered so that the content does not vanish during the closing animation.
  const [shown, setShown] = useState(release);
  if (release && release !== shown) setShown(release);
  const record = useRecordOutcome();
  return (
    <Dialog
      open={release !== null}
      onOpenChange={(open) => !open && onClose()}
      title="How did this release go?"
      description={shown ? `${shown.repoFullName} #${shown.prNumber}, ${shown.title}` : undefined}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} variant="primary" loading={record.isPending}>
            Record outcome
          </Button>
        </>
      }
    >
      {shown && <OutcomeForm key={shown.id} release={shown} record={record} onDone={onClose} />}
    </Dialog>
  );
}

interface OutcomeFormProps {
  release: ReleaseDTO;
  record: ReturnType<typeof useRecordOutcome>;
  onDone: () => void;
}

function OutcomeForm({ release, record, onDone }: OutcomeFormProps) {
  const [outcome, setOutcome] = useState<RecordableOutcome | null>(
    release.outcome === 'pending' ? null : release.outcome,
  );
  const [note, setNote] = useState(release.outcomeNote);
  const [incidentUrl, setIncidentUrl] = useState(release.incidentUrl ?? '');
  const [errors, setErrors] = useState<{ outcome?: string; incidentUrl?: string; form?: string }>(
    {},
  );
  const actor = useActingUser();
  const wantsLink = outcome !== null && outcome !== 'healthy';

  const { form, reject } = useInvalidFocus();
  const refuse = (problem: typeof errors) => {
    setErrors(problem);
    reject();
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (record.isPending) return;
    if (!outcome) return refuse({ outcome: 'Choose how the release went.' });
    const link = wantsLink ? incidentUrl.trim() : '';
    if (link && !/^https?:\/\/\S+$/.test(link)) {
      return refuse({ incidentUrl: 'Start the link with http:// or https://.' });
    }
    record.mutate(
      { id: release.id, outcome, note, ...(link ? { incidentUrl: link } : {}) },
      {
        onSuccess: () => {
          toast.success(`${release.repoFullName} #${release.prNumber} recorded`, {
            description: isFailure(outcome)
              ? `${OUTCOME_LOOK[outcome].label}. It counts as a failure in risk calibration.`
              : `${OUTCOME_LOOK[outcome].label}. Risk calibration is updated.`,
          });
          onDone();
        },
        onError: (error) => setErrors({ form: error.message }),
      },
    );
  };

  return (
    <form ref={form} id={FORM} noValidate onSubmit={submit} className="space-y-5">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-ink-muted">
        Merged {formatDate(release.mergedAt)} as{' '}
        <DecisionBadge decision={release.decisionAtMerge} />
        {release.riskScoreAtMerge !== null && <>with a score of {release.riskScoreAtMerge}</>}
      </p>
      <fieldset
        aria-describedby={errors.outcome ? 'outcome-error' : undefined}
        data-invalid={errors.outcome ? '' : undefined}
      >
        <legend className="mb-1.5 text-sm font-medium text-ink-2">Outcome</legend>
        <div className="grid gap-2 sm:grid-cols-2">
          {CHOICES.map((value) => {
            const { label, meaning, icon: Icon } = OUTCOME_LOOK[value];
            return (
              <label
                key={value}
                className={cn(
                  'relative flex cursor-pointer gap-2.5 rounded-md border border-(--ui-control-line) p-3 transition-colors duration-150',
                  'hover:border-(--ui-control-line-hover) has-checked:border-accent has-checked:bg-accent-dim',
                  'has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-accent',
                )}
              >
                <input
                  type="radio"
                  name="outcome"
                  value={value}
                  checked={outcome === value}
                  onChange={() => {
                    setOutcome(value);
                    setErrors({});
                  }}
                  className="absolute inset-0 cursor-[inherit] appearance-none outline-none"
                />
                <Icon aria-hidden className={cn('mt-0.5 size-4 shrink-0', ICON_TONE[value])} />
                <span>
                  <span className="block text-sm font-medium text-ink">{label}</span>
                  <span className="mt-0.5 block text-[0.8125rem] leading-5 text-ink-muted">
                    {meaning}
                  </span>
                </span>
              </label>
            );
          })}
        </div>
        {errors.outcome && (
          <p id="outcome-error" role="alert" className="mt-1.5 text-[0.8125rem] text-danger-fg">
            {errors.outcome}
          </p>
        )}
      </fieldset>
      <Field label="Note" optional hint="What happened, who noticed, and what fixed it.">
        <Textarea
          rows={3}
          maxLength={2000}
          value={note}
          onChange={(e) => setNote(e.target.value)}
        />
      </Field>
      {wantsLink && (
        <Field label="Incident link" optional error={errors.incidentUrl}>
          <Input
            type="url"
            inputMode="url"
            placeholder="https://"
            maxLength={500}
            value={incidentUrl}
            onChange={(e) => {
              setIncidentUrl(e.target.value);
              setErrors({});
            }}
          />
        </Field>
      )}
      {errors.form && (
        <p role="alert" className="text-sm text-danger-fg">
          {errors.form}
        </p>
      )}
      {!hasRole(actor, 'reviewer') && !errors.form && (
        <p className="text-sm text-ink-muted">
          Recording an outcome takes the reviewer role or higher. Your role is {actor.role}.
        </p>
      )}
    </form>
  );
}
