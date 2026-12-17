import { useState, type FormEvent } from 'react';
import type { ApiKeyDTO, ApiKeyScope, CreatedSecretDTO } from '@bifrost/shared';
import { Button, Checkbox, Dialog, Field, Input, Select } from '@/components/ui';
import { useCreateApiKey, useIsLive } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { formatDate } from '@/lib/format';
import { SCOPE_NAMES, SCOPES } from './catalog';
import { useInvalidFocus } from '../settings/useInvalidFocus';
import { SecretCard } from './SecretCard';

const LIFETIMES = [
  { value: '30', label: '30 days' },
  { value: '90', label: '90 days' },
  { value: '365', label: '1 year' },
  { value: 'never', label: 'No expiry' },
] as const;
type Lifetime = (typeof LIFETIMES)[number]['value'];

const DAY = 86_400_000;

export interface CreateKeyDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

/** Creates a key, then shows its secret once in the same dialog. */
export function CreateKeyDialog({ open, onOpenChange }: CreateKeyDialogProps) {
  const [created, setCreated] = useState<CreatedSecretDTO<ApiKeyDTO> | null>(null);
  const [busy, setBusy] = useState(false);
  const isLive = useIsLive();
  const where = isLive ? '' : ', in this sample only';

  const close = () => {
    onOpenChange(false);
    // Dropping the result is what makes the secret unreachable from here on.
    setCreated(null);
  };

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => (next ? onOpenChange(true) : close())}
      title={created ? `${created.resource.name} is created` : 'Create an API key'}
      description={
        created
          ? isLive
            ? 'Send it in the header Authorization, as Bearer followed by the key.'
            : 'A sample key. The API does not know it and rejects requests that use it.'
          : 'For scripts and automations that have no one to sign in. A key can only do what you tick here.'
      }
      footer={
        created ? (
          <Button onClick={close}>Done</Button>
        ) : (
          <>
            <Button onClick={close}>Cancel</Button>
            <Button variant="primary" type="submit" form="key-form" loading={busy}>
              Create key
            </Button>
          </>
        )
      }
    >
      {created ? (
        <SecretCard
          what="key"
          secret={created.secret}
          hint={
            created.resource.expiresAt
              ? `Works until ${formatDate(created.resource.expiresAt)}${where}.`
              : `Never expires${where}.`
          }
        />
      ) : (
        <KeyForm onBusy={setBusy} onCreated={setCreated} />
      )}
    </Dialog>
  );
}

interface KeyFormProps {
  onBusy: (busy: boolean) => void;
  onCreated: (created: CreatedSecretDTO<ApiKeyDTO>) => void;
}

function KeyForm({ onBusy, onCreated }: KeyFormProps) {
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<ApiKeyScope[]>(['pull_requests:read']);
  const [lifetime, setLifetime] = useState<Lifetime>('90');
  const [errors, setErrors] = useState<{ name?: string; scopes?: string; form?: string }>({});
  const create = useCreateApiKey();

  const { form, reject } = useInvalidFocus();

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const found = {
      ...(!name.trim() && { name: 'Give the key a name that says what uses it.' }),
      ...(!scopes.length && { scopes: 'Choose at least one thing the key may do.' }),
    };
    setErrors(found);
    if (Object.keys(found).length) return reject();
    onBusy(true);
    try {
      const expiresInDays = lifetime === 'never' ? undefined : Number(lifetime);
      onCreated(await create.mutateAsync({ name, scopes, expiresInDays }));
    } catch (error) {
      setErrors({ form: errorMessage(error) });
    } finally {
      onBusy(false);
    }
  };

  return (
    <form
      ref={form}
      id="key-form"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="space-y-5"
    >
      <Field label="Name" error={errors.name}>
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          maxLength={100}
          placeholder="Nightly report"
        />
      </Field>
      <fieldset
        data-invalid={errors.scopes ? '' : undefined}
        aria-describedby={errors.scopes ? 'key-scopes-error' : undefined}
      >
        <legend className="mb-2.5 text-sm font-medium text-ink-2">The key may</legend>
        <div className="space-y-3">
          {SCOPE_NAMES.map((scope) => (
            <Checkbox
              key={scope}
              checked={scopes.includes(scope)}
              onCheckedChange={(on) =>
                setScopes(SCOPE_NAMES.filter((s) => (s === scope ? on : scopes.includes(s))))
              }
              label={SCOPES[scope]}
              description={<code>{scope}</code>}
            />
          ))}
        </div>
        {errors.scopes && (
          <p id="key-scopes-error" role="alert" className="mt-2.5 text-[0.8125rem] text-danger-fg">
            {errors.scopes}
          </p>
        )}
      </fieldset>
      <Field
        label="Expires after"
        hint={
          lifetime === 'never'
            ? 'A key without an expiry has to be revoked by hand if it leaks.'
            : `On ${formatDate(Date.now() + Number(lifetime) * DAY)}.`
        }
      >
        <Select options={LIFETIMES} value={lifetime} onValueChange={setLifetime} />
      </Field>
      {errors.form && (
        <p role="alert" className="text-sm text-danger-fg">
          {errors.form}
        </p>
      )}
    </form>
  );
}
