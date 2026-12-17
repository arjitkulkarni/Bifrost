import { useState, type FormEvent } from 'react';
import { Plus } from 'lucide-react';
import { useNavigate } from 'react-router';
import { toast } from 'sonner';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { Button, Dialog, DialogClose, Field, Input, Textarea } from '@/components/ui';
import { useCreateProject, useIsLive } from '@/data/hooks';
import { useInvalidFocus } from '../settings/useInvalidFocus';

const FORM = 'create-project';

/** Creates a project and opens it. The rules match the contract: 2 to 100 characters, unique name. */
export function CreateProjectDialog() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | null>(null);
  const create = useCreateProject();
  const navigate = useNavigate();
  const isAdmin = useIsAdmin();
  const isLive = useIsLive();
  const { form, reject } = useInvalidFocus();
  // Both the rule here and a name that is taken are about the name field.
  const refuse = (problem: string) => {
    setError(problem);
    reject();
  };

  const onOpenChange = (next: boolean) => {
    setOpen(next);
    if (!next) return;
    setName('');
    setDescription('');
    setError(null);
  };

  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (create.isPending) return;
    if (name.trim().length < 2) {
      refuse('Enter a name with at least 2 characters.');
      return;
    }
    create.mutate(
      { name, description },
      {
        onSuccess: (project) => {
          setOpen(false);
          toast.success(`${project.name} created`);
          void navigate(`/app/projects/${project.id}`);
        },
        onError: (reason) => refuse(reason.message),
      },
    );
  };

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      trigger={
        <Button variant="primary" icon={<Plus aria-hidden />}>
          New project
        </Button>
      }
      title="New project"
      description="A project groups the repositories that ship together and holds one risk policy for all of them."
      footer={
        <>
          <DialogClose>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            type="submit"
            form={FORM}
            variant="primary"
            loading={create.isPending}
            disabled={!isAdmin}
          >
            Create project
          </Button>
        </>
      }
    >
      <form ref={form} id={FORM} noValidate onSubmit={submit} className="space-y-5">
        {!isAdmin && <RoleNote what="Creating a project" />}
        <Field label="Name" required error={error}>
          <Input
            value={name}
            maxLength={100}
            autoComplete="off"
            placeholder="Billing"
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
          />
        </Field>
        <Field label="Description" optional hint="What ships together, and why it matters.">
          <Textarea
            rows={3}
            value={description}
            maxLength={1000}
            onChange={(e) => setDescription(e.target.value)}
          />
        </Field>
        <p className="border-t border-line pt-4 text-[0.8125rem] leading-5 text-ink-muted">
          {isLive
            ? 'The project starts with the default risk policy. Next, connect its repositories.'
            : 'The project is saved in this browser with the default risk policy. Repositories can only be connected in your own workspace, so its graph stays empty here.'}
        </p>
      </form>
    </Dialog>
  );
}
