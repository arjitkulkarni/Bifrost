import { useState, type FormEvent } from 'react';
import type { CreatedSecretDTO, OutboundEventType, OutboundWebhookDTO } from '@bifrost/shared';
import { Button, Checkbox, Dialog, Field, Input } from '@/components/ui';
import { useCreateWebhook, useIsLive, useUpdateWebhook } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { toast } from 'sonner';
import { EVENT_TYPES, EVENTS } from './catalog';
import { useInvalidFocus } from '../settings/useInvalidFocus';
import { SecretCard } from './SecretCard';

export interface WebhookDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The webhook to edit, or null to add one. */
  webhook: OutboundWebhookDTO | null;
}

/** Adds or edits a webhook. After adding, the same dialog hands over the signing secret. */
export function WebhookDialog({ open, onOpenChange, webhook }: WebhookDialogProps) {
  const [created, setCreated] = useState<CreatedSecretDTO<OutboundWebhookDTO> | null>(null);
  const [busy, setBusy] = useState(false);
  const isLive = useIsLive();

  const close = () => {
    onOpenChange(false);
    setCreated(null);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={
        created ? `${created.resource.name} is added` : webhook ? 'Edit webhook' : 'Add a webhook'
      }
      description={
        created
          ? 'Give the receiver this secret so that it can check the signature on every request.'
          : isLive
            ? 'Bifröst sends a signed POST request to this address for each event you choose.'
            : 'Bifröst would send a signed POST request to this address. In the sample workspace nothing is sent.'
      }
      footer={
        created ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" type="submit" form="webhook-form" loading={busy}>
              {webhook ? 'Save changes' : 'Add webhook'}
            </Button>
          </>
        )
      }
    >
      {created ? (
        <SecretCard
          what="signing secret"
          secret={created.secret}
          hint={
            isLive
              ? 'Store it where the receiver can read it, not in its source code.'
              : 'A sample secret. It signs nothing outside this browser.'
          }
        />
      ) : (
        <WebhookForm webhook={webhook} onBusy={setBusy} onCreated={setCreated} onSaved={close} />
      )}
    </Dialog>
  );
}

interface WebhookFormProps {
  webhook: OutboundWebhookDTO | null;
  onBusy: (busy: boolean) => void;
  onCreated: (created: CreatedSecretDTO<OutboundWebhookDTO>) => void;
  onSaved: () => void;
}

type Errors = Partial<Record<'name' | 'url' | 'events' | 'form', string>>;

function validate(name: string, url: string, events: OutboundEventType[]): Errors {
  const errors: Errors = {};
  if (!name.trim()) errors.name = 'Give the webhook a name, such as Release channel.';
  if (!URL.canParse(url.trim()) || !/^https?:$/.test(new URL(url.trim()).protocol))
    errors.url = 'Enter a full address that starts with https://.';
  if (events.length === 0) errors.events = 'Choose at least one event.';
  return errors;
}

function WebhookForm({ webhook, onBusy, onCreated, onSaved }: WebhookFormProps) {
  const [name, setName] = useState(webhook?.name ?? '');
  const [url, setUrl] = useState(webhook?.url ?? '');
  const [events, setEvents] = useState<OutboundEventType[]>(webhook?.events ?? []);
  const [errors, setErrors] = useState<Errors>({});
  const create = useCreateWebhook();
  const update = useUpdateWebhook();

  const toggle = (type: OutboundEventType, on: boolean) => {
    setEvents(EVENT_TYPES.filter((t) => (t === type ? on : events.includes(t))));
    setErrors((e) => ({ ...e, events: undefined }));
  };

  const { form, reject } = useInvalidFocus();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found = validate(name, url, events);
    setErrors(found);
    if (Object.keys(found).length) return reject();
    onBusy(true);
    try {
      if (webhook) {
        // Only what changed: the audit log names the edited fields.
        const patch = {
          ...(name.trim() !== webhook.name && { name }),
          ...(url.trim() !== webhook.url && { url }),
          ...(events.join() !== webhook.events.join() && { events }),
        };
        if (Object.keys(patch).length) {
          await update.mutateAsync({ id: webhook.id, patch });
          toast.success('Webhook saved');
        }
        onSaved();
      } else {
        onCreated(await create.mutateAsync({ name, url, events }));
      }
    } catch (error) {
      setErrors({ form: errorMessage(error) });
    } finally {
      onBusy(false);
    }
  };

  return (
    <form
      ref={form}
      id="webhook-form"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="space-y-5"
    >
      <Field label="Name" error={errors.name}>
        <Input value={name} onChange={(e) => setName(e.target.value)} maxLength={100} />
      </Field>
      <Field label="Address" error={errors.url}>
        <Input
          value={url}
          onChange={(e) => setUrl(e.target.value)}
          placeholder="https://automation.example.com/hooks/releases"
          inputMode="url"
          autoCapitalize="none"
          spellCheck={false}
        />
      </Field>
      <fieldset
        data-invalid={errors.events ? '' : undefined}
        aria-describedby={errors.events ? 'webhook-events-error' : undefined}
      >
        <legend className="mb-2.5 text-sm font-medium text-ink-2">Send a request when</legend>
        <div className="grid gap-x-6 gap-y-3.5 sm:grid-cols-2">
          {EVENT_TYPES.map((type) => (
            <Checkbox
              key={type}
              checked={events.includes(type)}
              onCheckedChange={(on) => toggle(type, on)}
              label={EVENTS[type].label}
              description={EVENTS[type].when}
            />
          ))}
        </div>
        {errors.events && (
          <p
            id="webhook-events-error"
            role="alert"
            className="mt-2.5 text-[0.8125rem] text-danger-fg"
          >
            {errors.events}
          </p>
        )}
      </fieldset>
      {errors.form && (
        <p role="alert" className="text-sm text-danger-fg">
          {errors.form}
        </p>
      )}
    </form>
  );
}
