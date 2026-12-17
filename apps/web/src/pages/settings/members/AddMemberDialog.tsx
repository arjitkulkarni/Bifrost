import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { Role } from '@bifrost/shared';
import { Button, Code, CopyButton, Dialog, Field, Input, Select } from '@/components/ui';
import { useActingUser, useAddMember, useWorkspaceView } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { rolesToGive, ROLE_SUMMARY } from '../roles';
import { useInvalidFocus } from '../useInvalidFocus';

export interface AddMemberDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function AddMemberDialog({ open, onOpenChange }: AddMemberDialogProps) {
  const add = useAddMember();
  const live = useWorkspaceView().kind === 'live';
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      size="sm"
      title="Add a member"
      description={
        live
          ? 'They need an account with this address already. Bifröst sends no email, so tell them yourself.'
          : 'They appear in the sample workspace at once. No invitation is sent.'
      }
      footer={
        <>
          <Button onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button variant="primary" type="submit" form="member-form" loading={add.isPending}>
            Add member
          </Button>
        </>
      }
    >
      <MemberForm add={add} onDone={() => onOpenChange(false)} />
    </Dialog>
  );
}

interface MemberFormProps {
  add: ReturnType<typeof useAddMember>;
  onDone: () => void;
}

/** Mounted with the dialog body, so every opening starts empty. */
function MemberForm({ add, onDone }: MemberFormProps) {
  const view = useWorkspaceView();
  const actor = useActingUser();
  const live = view.kind === 'live';
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('developer');
  const [error, setError] = useState<string | null>(null);
  const { form, reject } = useInvalidFocus();

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setError(null);
    try {
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()))
        throw new Error('Enter a complete email address, such as name@example.com.');
      const member = await add.mutateAsync({ email: email.trim(), name, role });
      toast.success(`${member.name} added`, {
        description: live
          ? `They choose ${view.organizationName} in their account menu.`
          : undefined,
      });
      onDone();
    } catch (problem) {
      // Nearly every rule this form can break is about the address, and the cursor has to go
      // somewhere for the others too.
      setError(errorMessage(problem));
      reject();
    }
  };

  return (
    <form
      ref={form}
      id="member-form"
      noValidate
      onSubmit={(e) => void submit(e)}
      className="space-y-5"
    >
      <Field label="Email" error={error}>
        <Input
          type="email"
          value={email}
          onChange={(e) => setEmail(e.target.value)}
          placeholder="name@example.com"
          autoComplete="off"
        />
      </Field>
      {!live && (
        <Field label="Name" optional hint="Taken from the address if you leave it empty.">
          <Input
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            autoComplete="off"
          />
        </Field>
      )}
      <Field
        label="Role"
        hint={
          <>
            {ROLE_SUMMARY[role]}
            {actor.role !== 'owner' && ' Only the owner can make someone an admin.'}
          </>
        }
      >
        <Select options={rolesToGive(actor)} value={role} onValueChange={setRole} />
      </Field>
      {live && <RegistrationAddress />}
    </form>
  );
}

/** For the person who has no account yet, because nobody can be added without one. */
function RegistrationAddress() {
  const address = `${window.location.origin}/register`;
  return (
    <div className="border-t border-line pt-4 text-[0.8125rem] leading-5 text-ink-muted">
      <p>Somebody without an account creates one here first:</p>
      <p className="mt-1 flex items-center gap-1">
        <Code wrap>{address}</Code>
        <CopyButton value={address} what="address of the registration" />
      </p>
    </div>
  );
}
