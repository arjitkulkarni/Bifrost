import { useState, type FormEvent } from 'react';
import { toast } from 'sonner';
import type { RepositoryDTO } from '@bifrost/shared';
import { Button, Field, Input } from '@/components/ui';
import { useConnectVercel } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { Notice } from '../Notice';
import { OutsideLink } from '../OutsideLink';
import { TokenInput } from '../TokenInput';
import { useInvalidFocus } from '../useInvalidFocus';
import type { VercelSettings } from './details';
import { VercelProjects } from './VercelProjects';

/** Which token is in use: one of this organisation, the one of the server, or none. */
export type TokenInUse = 'own' | 'server' | 'none';

export interface VercelFormProps {
  inUse: TokenInUse;
  settings: VercelSettings;
  repositories: RepositoryDTO[] | undefined;
  onSaved: () => void;
  onCancel: () => void;
}

const TOKENS_PAGE = 'https://vercel.com/account/settings/tokens';

const TOKEN_HINT: Record<TokenInUse, string> = {
  own: 'Leave this empty to keep the token that is stored.',
  server: 'Leave this empty to go on with the token of the server.',
  none: 'Bifröst asks Vercel whether it works, then stores it encrypted. Nobody can read it back.',
};

// The same rules as in the API, so that a slip is found before Vercel is asked.

function tokenMistake(token: string, required: boolean): string | null {
  if (!token) return required ? 'Paste the token first.' : null;
  return token.length < 10 || token.length > 400
    ? 'This does not look like a whole Vercel token. Copy it again.'
    : null;
}

const teamMistake = (teamId: string) =>
  /^[\w-]{0,80}$/.test(teamId) ? null : 'This is not the id of a team. One looks like team_abc123.';

const projectMistake = (project: string) =>
  /^[\w.-]{0,100}$/.test(project.trim())
    ? null
    : 'Enter the id or the name of one project, without spaces or slashes.';

export function VercelForm({ inUse, settings, repositories, onSaved, onCancel }: VercelFormProps) {
  const connect = useConnectVercel();
  const [token, setToken] = useState('');
  const [teamId, setTeamId] = useState(settings.teamId ?? '');
  const [projects, setProjects] = useState(settings.projects);
  const [submitted, setSubmitted] = useState(false);
  const { form, reject } = useInvalidFocus();

  // The server's token works with one fixed team, so there is nothing to enter next to it.
  const asksForTeam = inUse !== 'server' || token.trim() !== '';
  const mistakes = {
    token: tokenMistake(token.trim(), inUse === 'none'),
    team: asksForTeam ? teamMistake(teamId.trim()) : null,
    project: Object.values(projects).some(projectMistake),
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    setSubmitted(true);
    if (mistakes.token || mistakes.team || mistakes.project) return reject();
    try {
      await connect.mutateAsync({
        ...(token.trim() && { token: token.trim() }),
        ...(asksForTeam && teamId.trim() && { teamId: teamId.trim() }),
        projects: Object.fromEntries(
          Object.entries(projects)
            .map(([key, value]) => [key, value.trim()] as const)
            .filter(([, value]) => value),
        ),
      });
      toast.success(inUse === 'none' ? 'Vercel connected' : 'Vercel settings saved');
      onSaved();
    } catch {
      // The reason is shown above the buttons.
    }
  };

  return (
    <form
      ref={form}
      noValidate
      aria-label="Vercel"
      onSubmit={(e) => void submit(e)}
      className="max-w-2xl space-y-5"
    >
      <Field
        label="Access token"
        optional={inUse !== 'none'}
        hint={
          <>
            {TOKEN_HINT[inUse]}{' '}
            <OutsideLink href={TOKENS_PAGE}>Create a token on Vercel</OutsideLink>
          </>
        }
        error={submitted && mistakes.token}
      >
        <TokenInput value={token} onValueChange={setToken} />
      </Field>
      {asksForTeam && (
        <Field
          label="Team id"
          optional
          hint="You find it in the settings of the team, under General. Leave it empty when the projects belong to your personal account."
          error={submitted && mistakes.team}
        >
          <Input
            value={teamId}
            onChange={(e) => setTeamId(e.target.value)}
            placeholder="team_abc123"
            autoComplete="off"
            autoCapitalize="none"
            spellCheck={false}
          />
        </Field>
      )}
      <VercelProjects
        repositories={repositories}
        projects={projects}
        onChange={(key, value) => setProjects((p) => ({ ...p, [key]: value }))}
        mistakeIn={(value) => (submitted ? projectMistake(value) : null)}
      />
      {connect.isError && (
        <Notice tone="danger" role="alert">
          {errorMessage(connect.error)}
        </Notice>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="primary" loading={connect.isPending}>
          {inUse === 'none' ? 'Connect Vercel' : 'Check and save'}
        </Button>
        <Button variant="ghost" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
