import { useState, type KeyboardEvent } from 'react';
import { toast } from 'sonner';
import { Button, Code, Field, SegmentedControl } from '@/components/ui';
import { useConnectGithub } from '@/data/hooks';
import { errorMessage, isApiError } from '@/lib/api';
import { Notice } from './Notice';
import { OutsideButton } from './OutsideLink';
import { TokenInput } from './TokenInput';
import { useInvalidFocus } from './useInvalidFocus';

export interface GithubTokenFormProps {
  onConnected?: () => void;
}

/** What the API asks GitHub for, with the names of GitHub's own form. */
const PERMISSIONS: ReadonlyArray<{ name: string; access: string; use: string }> = [
  { name: 'Contents', access: 'Read', use: 'Read both sides of a change' },
  { name: 'Pull requests', access: 'Read and write', use: 'Read them and write one comment' },
  {
    name: 'Commit statuses',
    access: 'Read and write',
    use: 'Show the decision next to the commit',
  },
  { name: 'Webhooks', access: 'Read and write', use: 'Learn about new commits' },
  { name: 'Actions', access: 'Read and write', use: 'Start the checks and read their results' },
];

/** GitHub documents these parameters: the form opens with the permissions already chosen. */
const NEW_FINE_GRAINED = `https://github.com/settings/personal-access-tokens/new?${new URLSearchParams(
  {
    name: 'Bifröst',
    description: 'Reads pull requests, runs their checks and reports the decision.',
    contents: 'read',
    pull_requests: 'write',
    statuses: 'write',
    repository_hooks: 'write',
    actions: 'write',
  },
)}`;
const NEW_CLASSIC = 'https://github.com/settings/tokens/new';

type Kind = 'fine_grained' | 'classic';
const KINDS: ReadonlyArray<{ value: Kind; label: string }> = [
  { value: 'fine_grained', label: 'Fine-grained token' },
  { value: 'classic', label: 'Classic token' },
];

/** The API checks the rest. These two mistakes are clear without asking GitHub. */
function mistakeIn(token: string): string | null {
  if (!token) return 'Paste the token first.';
  if (token.length < 20) return 'This is too short for a GitHub token. Copy it again.';
  return token.length > 400 ? 'This is too long for a GitHub token. Copy only the token.' : null;
}

/**
 * Live only, for admins. Checks a GitHub token and stores it for the organisation. It stands on the
 * settings page and inside a dialog, so it is no form of its own and has no heading.
 */
export function GithubTokenForm({ onConnected }: GithubTokenFormProps) {
  const connect = useConnectGithub();
  const [kind, setKind] = useState<Kind>('fine_grained');
  const [token, setToken] = useState('');
  /** `about` is the field when another token would help, and the service when trying again would. */
  const [problem, setProblem] = useState<{ about: 'token' | 'service'; text: string } | null>(null);
  const { form, reject } = useInvalidFocus<HTMLDivElement>();

  const submit = async () => {
    if (connect.isPending) return;
    const mistake = mistakeIn(token.trim());
    setProblem(mistake ? { about: 'token', text: mistake } : null);
    if (mistake) return reject();
    try {
      const { accountLabel } = await connect.mutateAsync({ token: token.trim() });
      setToken('');
      toast.success(accountLabel ? `GitHub connected as ${accountLabel}` : 'GitHub connected');
      onConnected?.();
    } catch (error) {
      const refused = isApiError(error) && (error.status === 400 || error.status === 422);
      setProblem({ about: refused ? 'token' : 'service', text: errorMessage(error) });
      if (refused) reject();
    }
  };

  // Enter would otherwise send a form that this one stands in.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Enter' || !(event.target instanceof HTMLInputElement)) return;
    event.preventDefault();
    if (event.target.type === 'text') void submit();
  };

  return (
    <div
      ref={form}
      role="group"
      aria-label="GitHub access token"
      onKeyDown={onKeyDown}
      className="@container max-w-2xl space-y-5"
    >
      <div>
        <SegmentedControl
          label="Kind of token"
          options={KINDS}
          value={kind}
          onValueChange={setKind}
        />
        {kind === 'fine_grained' ? <FineGrained /> : <Classic />}
      </div>

      <Field
        label="Access token"
        hint="Bifröst asks GitHub whether it works, then stores it encrypted. Nobody can read it back."
        error={problem?.about === 'token' && problem.text}
      >
        <TokenInput value={token} onValueChange={setToken} />
      </Field>
      {problem?.about === 'service' && (
        <Notice tone="danger" role="alert">
          {problem.text}
        </Notice>
      )}
      <Button variant="primary" loading={connect.isPending} onClick={() => void submit()}>
        Check and save token
      </Button>
    </div>
  );
}

function FineGrained() {
  return (
    <div className="mt-4 space-y-3 text-sm leading-6 text-ink-4">
      <p>Choose the repositories you want to connect. The token needs these permissions:</p>
      <ul className="rounded-md border border-line bg-surface px-3.5 py-1">
        {PERMISSIONS.map(({ name, access, use }) => (
          <li
            key={name}
            className="grid grid-cols-[minmax(0,1fr)_auto] gap-x-4 border-b border-line py-1.5 last:border-b-0 @md:grid-cols-[8.5rem_7.5rem_minmax(0,1fr)]"
          >
            <span className="font-medium text-ink-2">{name}</span>
            <span>{access}</span>
            <span className="text-ink-muted max-@md:col-span-2">{use}</span>
          </li>
        ))}
      </ul>
      <p>
        For repositories of an organisation, choose it as the resource owner. Until the organisation
        has approved the token, it reads only public repositories.
      </p>
      <AdminRights />
      <OutsideButton href={NEW_FINE_GRAINED}>
        Create it on GitHub with these permissions
      </OutsideButton>
    </div>
  );
}

function Classic() {
  return (
    <div className="mt-4 space-y-3 text-sm leading-6 text-ink-4">
      <p>
        Give it the scope <Code>repo</Code>. It then reaches every repository of your account, so a
        fine-grained token is the safer choice where GitHub offers one.
      </p>
      <AdminRights />
      <OutsideButton href={NEW_CLASSIC}>Create it on GitHub</OutsideButton>
    </div>
  );
}

const AdminRights = () => (
  <p>
    Use an account that is an administrator of the repositories. GitHub lets nobody else add the
    webhook that reports new commits.
  </p>
);
