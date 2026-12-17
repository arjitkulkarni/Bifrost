import { useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import {
  connectRepositorySchema,
  type ConnectRepositoryInput,
  type RepositoryDTO,
} from '@bifrost/shared';
import {
  Button,
  Checkbox,
  Dialog,
  Field,
  Input,
  SegmentedControl,
  Select,
  Skeleton,
} from '@/components/ui';
import {
  useConnectRepository,
  useIntegrations,
  useLocalRepositories,
  useRepositories,
  useServerMeta,
} from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { useInvalidFocus } from '../settings/useInvalidFocus';

const FORM = 'connect-repository';

type Provider = ConnectRepositoryInput['provider'];
const PROVIDERS = [
  { value: 'github', label: 'GitHub' },
  { value: 'local', label: 'On the API’s computer' },
] as const;

export interface ConnectRepositoryDialogProps {
  projectId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onConnected?: (repository: RepositoryDTO) => void;
}

/** Live only. Connects a GitHub repository, or a local one where the server allows that. */
export function ConnectRepositoryDialog({
  projectId,
  open,
  onOpenChange,
  onConnected,
}: ConnectRepositoryDialogProps) {
  const connect = useConnectRepository();
  // While GitHub is being asked, closing would hide whether it worked.
  const change = (next: boolean) => {
    if (!connect.isPending) onOpenChange(next);
  };
  return (
    <Dialog
      open={open}
      onOpenChange={change}
      title="Connect a repository"
      description="Bifröst reads its default branch and adds its files, endpoints and calls to the map of this project."
      footer={
        <>
          <Button variant="ghost" disabled={connect.isPending} onClick={() => change(false)}>
            Cancel
          </Button>
          <Button type="submit" form={FORM} variant="primary" loading={connect.isPending}>
            Connect
          </Button>
        </>
      }
    >
      <ConnectForm
        projectId={projectId}
        onSubmit={async (repository) => {
          const connected = await connect.mutateAsync({ projectId, repository });
          toast.success(`${connected.fullName} is connected`, {
            description: connected.webhookError ?? 'Its default branch is being read now.',
          });
          onOpenChange(false);
          onConnected?.(connected);
        }}
      />
    </Dialog>
  );
}

interface ConnectFormProps {
  projectId: string;
  /** Rejects with the reason when the repository could not be connected. */
  onSubmit: (repository: ConnectRepositoryInput) => Promise<void>;
}

/** Only mounted while the dialog is open, so every opening starts with empty fields. */
function ConnectForm({ projectId, onSubmit }: ConnectFormProps) {
  const meta = useServerMeta();
  const integrations = useIntegrations();
  const allowsLocal = meta.data?.features.localRepositories === true;
  const github = integrations.data?.find((i) => i.provider === 'github');
  const hasGithub = github?.status === 'connected' || github?.status === 'env';

  const [chosen, setChosen] = useState<Provider | null>(null);
  const [name, setName] = useState('');
  const [path, setPath] = useState('');
  const [installWebhook, setInstallWebhook] = useState(true);
  const [errors, setErrors] = useState<{ name?: string; path?: string; form?: string }>({});
  const { form, reject } = useInvalidFocus();

  if (meta.isPending || integrations.isPending)
    return (
      <div aria-busy className="space-y-4">
        <Skeleton className="h-9 w-64" />
        <Skeleton className="h-16" />
      </div>
    );

  const provider = allowsLocal ? (chosen ?? (hasGithub ? 'github' : 'local')) : 'github';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input =
      provider === 'github'
        ? { provider, fullName: fromAddress(name), installWebhook }
        : { provider, fullName: name, localPath: path };
    const parsed = connectRepositorySchema.safeParse(input);
    if (!parsed.success) {
      const wrong = new Set(parsed.error.issues.map((issue) => issue.path[0]));
      setErrors({
        ...(wrong.has('fullName') && {
          name: 'Enter it as owner/name, such as acme/customer-api.',
        }),
        ...(wrong.has('localPath') && { path: 'Enter the full path of the folder.' }),
      });
      return reject();
    }
    setErrors({});
    try {
      await onSubmit(parsed.data);
    } catch (error) {
      setErrors({ form: errorMessage(error) });
    }
  };

  return (
    <form ref={form} id={FORM} noValidate onSubmit={(e) => void submit(e)} className="space-y-5">
      {allowsLocal && (
        <SegmentedControl
          label="Where the repository is"
          options={PROVIDERS}
          value={provider}
          onValueChange={(next) => {
            setChosen(next);
            setErrors({});
          }}
        />
      )}

      {provider === 'github' && !hasGithub && (
        <p className="rounded-md border border-line px-3 py-2 text-[0.8125rem] leading-5 text-ink-4">
          GitHub is not connected to this organisation.{' '}
          <Link
            to="/app/settings?tab=integrations"
            className="font-medium text-accent-fg underline underline-offset-4"
          >
            Add an access token
          </Link>{' '}
          first.
        </p>
      )}
      {provider === 'local' && (
        <FoundRepositories
          projectId={projectId}
          path={path}
          onPick={(repository) => {
            setName(repository.fullName);
            setPath(repository.localPath);
            setErrors({});
          }}
        />
      )}

      {provider === 'local' && (
        <Field
          label="Folder"
          required
          error={errors.path}
          hint="A git repository on the computer that runs the API. It is read and never changed."
        >
          <Input
            value={path}
            onChange={(e) => setPath(e.target.value)}
            autoCapitalize="none"
            spellCheck={false}
            className="font-mono"
          />
        </Field>
      )}
      <Field
        label="Repository"
        required
        error={errors.name}
        hint={
          provider === 'github'
            ? 'As owner/name, or paste its address on GitHub.'
            : 'The name to show for it, as owner/name.'
        }
      >
        <Input
          value={name}
          onChange={(e) => setName(e.target.value)}
          placeholder="acme/customer-api"
          autoCapitalize="none"
          autoComplete="off"
          spellCheck={false}
        />
      </Field>
      {provider === 'github' && (
        <Checkbox
          checked={installWebhook}
          onCheckedChange={setInstallWebhook}
          label="Install the webhook"
          description="GitHub then reports new pull requests by itself. The token has to be allowed to manage webhooks."
        />
      )}
      {errors.form && (
        <p role="alert" className="text-sm wrap-anywhere text-danger-fg">
          {errors.form}
        </p>
      )}
    </form>
  );
}

/** Offers the repositories that the server found by itself and that are not part of the project. */
function FoundRepositories({
  projectId,
  path,
  onPick,
}: {
  projectId: string;
  path: string;
  onPick: (repository: { fullName: string; localPath: string }) => void;
}) {
  const found = useLocalRepositories();
  const connected = useRepositories(projectId);
  const taken = new Set(connected.data?.map((r) => r.fullName.toLowerCase()));
  const free = found.data?.filter((r) => !taken.has(r.fullName.toLowerCase())) ?? [];
  if (free.length === 0) return null;
  return (
    <Field label="Found on the server" optional hint="Fills in the two fields below.">
      <Select
        options={[
          { value: '', label: 'Choose a repository' },
          ...free.map((r) => ({ value: r.localPath, label: r.fullName })),
        ]}
        value={free.some((r) => r.localPath === path) ? path : ''}
        onValueChange={(value) =>
          onPick(free.find((r) => r.localPath === value) ?? { fullName: '', localPath: '' })
        }
      />
    </Field>
  );
}

/** "https://github.com/acme/api/pull/3" and "git@github.com:acme/api.git" to "acme/api". */
export function fromAddress(text: string): string {
  const found = /github\.com[/:]([\w.-]+)\/([\w.-]+)/i.exec(text);
  return found ? `${found[1]}/${found[2]!.replace(/\.git$/, '')}` : text.trim();
}
