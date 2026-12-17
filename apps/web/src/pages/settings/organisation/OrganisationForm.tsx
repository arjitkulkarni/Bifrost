import { useRef, useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { OrganizationDTO } from '@bifrost/shared';
import { useAuth } from '@/app/auth';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { Button, Code, ConfirmDialog, Field, Input } from '@/components/ui';
import { useIsLive, useUpdateOrganization } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { formatDate, formatNumber } from '@/lib/format';
import { FactRow, Section } from '../Section';
import { useInvalidFocus } from '../useInvalidFocus';
import { useReturnFocus } from '../useReturnFocus';
import { Explanations } from './Explanations';
import { MAX_DAYS, MIN_DAYS, Retention } from './Retention';

/** What somebody has typed. A field that is not in here shows what is saved. */
interface Draft {
  name?: string;
  days?: string;
  aiEnabled?: boolean;
  aiModel?: string;
}

export function OrganisationForm({ organization }: { organization: OrganizationDTO }) {
  const { settings } = organization;
  const live = useIsLive();
  const isAdmin = useIsAdmin();
  const { refresh } = useAuth();
  const update = useUpdateOrganization();
  // Only the changes, so that a refresh in the background never takes away what somebody types.
  const [draft, setDraft] = useState<Draft>({});
  const [submitted, setSubmitted] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const { form, reject } = useInvalidFocus();
  // The button that had the focus is disabled once there is nothing left to save.
  const top = useRef<HTMLDivElement>(null);
  useReturnFocus(confirming, top);

  const name = draft.name ?? organization.name;
  const days = draft.days ?? String(settings.dataRetentionDays);
  const aiEnabled = draft.aiEnabled ?? settings.aiEnabled;
  const aiModel = draft.aiModel ?? settings.aiModel ?? '';
  const change = (next: Draft) => setDraft((current) => ({ ...current, ...next }));

  const patch = {
    ...(name.trim() !== organization.name && { name: name.trim() }),
    ...(Number(days) !== settings.dataRetentionDays && { dataRetentionDays: Number(days) }),
    ...(aiEnabled !== settings.aiEnabled && { aiEnabled }),
    ...((aiModel.trim() || null) !== settings.aiModel && { aiModel: aiModel.trim() || null }),
  };
  const dirty = Object.keys(patch).length > 0;
  const nameMistake = name.trim().length < 2 && 'Use at least 2 characters.';
  const validDays = /^\d+$/.test(days) && Number(days) >= MIN_DAYS && Number(days) <= MAX_DAYS;
  const daysMistake = !validDays && 'Enter a whole number of days from 7 to 3,650.';

  const discard = () => {
    setDraft({});
    setSubmitted(false);
    update.reset();
  };
  const save = async () => {
    await update.mutateAsync(patch);
    // The name in the top bar and the account menu comes with the session.
    if (live && patch.name) await refresh();
    discard();
    toast.success('Organisation settings saved');
    top.current?.focus({ preventScroll: true });
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (nameMistake || daysMistake) return reject();
    if (!dirty) return;
    // A shorter period deletes data, and nobody gets that back.
    if (live && Number(days) < settings.dataRetentionDays) return setConfirming(true);
    // The reason is shown next to the button.
    await save().catch(() => undefined);
  };

  return (
    <div ref={top} tabIndex={-1} className="outline-none">
      <form ref={form} noValidate onSubmit={(e) => void submit(e)}>
        <fieldset disabled={!isAdmin} aria-label="Organisation settings" className="min-w-0">
          <Section title="Organisation">
            <div className="max-w-md space-y-5">
              <Field label="Name" error={submitted && nameMistake}>
                <Input
                  value={name}
                  onChange={(e) => change({ name: e.target.value })}
                  maxLength={100}
                  autoComplete="off"
                />
              </Field>
              <dl>
                <FactRow name="Short name">
                  <Code>{organization.slug}</Code>
                  <span className="mt-1 block text-[0.8125rem] leading-5 text-ink-muted">
                    Stays the same when you change the name.
                  </span>
                </FactRow>
                <FactRow name="Created">{formatDate(organization.createdAt)}</FactRow>
              </dl>
            </div>
          </Section>
          <Retention
            days={days}
            onDaysChange={(value) => change({ days: value })}
            mistake={(submitted || days === '') && daysMistake}
          />
          <Explanations
            enabled={aiEnabled}
            onEnabledChange={(value) => change({ aiEnabled: value })}
            model={aiModel}
            onModelChange={(value) => change({ aiModel: value })}
            usesDefault={settings.aiModel === null}
            disabled={!isAdmin}
          />
        </fieldset>

        <div className="flex flex-wrap items-center gap-x-4 gap-y-3 border-t border-line pt-5">
          {isAdmin ? (
            <>
              <Button type="submit" variant="primary" disabled={!dirty} loading={update.isPending}>
                Save changes
              </Button>
              <Button variant="ghost" disabled={!dirty} onClick={discard}>
                Discard
              </Button>
              <p role="status" className="text-sm text-ink-muted">
                {dirty && 'You have unsaved changes.'}
              </p>
            </>
          ) : (
            <RoleNote what="Changing these settings" />
          )}
          {update.isError && !confirming && (
            <p role="alert" className="text-sm text-danger-fg">
              {errorMessage(update.error)}
            </p>
          )}
        </div>
      </form>

      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Keep data for ${formatNumber(Number(days))} days instead of ${formatNumber(settings.dataRetentionDays)}?`}
        description={`The analyses, evidence and explanations of every pull request that was closed more than ${formatNumber(Number(days))} days ago are deleted when the server next cleans up, which can be within minutes. This cannot be undone.`}
        confirmLabel="Save and delete older data"
        cancelLabel="Back to the settings"
        onConfirm={save}
      />
    </div>
  );
}
