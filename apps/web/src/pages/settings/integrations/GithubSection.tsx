import { useRef, useState } from 'react';
import { Link } from 'react-router';
import { toast } from 'sonner';
import type { IntegrationDTO, RepositoryDTO } from '@bifrost/shared';
import { Button, ConfirmDialog } from '@/components/ui';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { useDisconnectIntegration, useServerMeta } from '@/data/hooks';
import { pluralize } from '@/lib/format';
import { GithubTokenForm } from '../GithubTokenForm';
import { Notice } from '../Notice';
import { FactRow } from '../Section';
import { useReturnFocus } from '../useReturnFocus';
import { ConnectionBadge, Notes, Problem, TokenFacts } from './Connection';
import { connectionState } from './details';
import { ServiceSection } from './services';

export interface GithubSectionProps {
  integration: IntegrationDTO;
  /** Undefined while they load, or when they could not be loaded. */
  repositories: RepositoryDTO[] | undefined;
}

export function GithubSection({ integration, repositories }: GithubSectionProps) {
  const isAdmin = useIsAdmin();
  const [replacing, setReplacing] = useState(false);
  const [asking, setAsking] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  useReturnFocus(asking, top);

  const { status, tokenLast4, accountLabel, details } = integration;
  const own = tokenLast4 !== null;
  // A repository can belong to several projects.
  const names = repositories?.filter((r) => r.provider === 'github').map((r) => r.repoKey);
  const count = names && new Set(names).size;
  // A token that works is only replaced on request. Otherwise the form is what to do next.
  const needed = status === 'not_connected' || status === 'error';

  const onConnected = () => {
    setReplacing(false);
    top.current?.focus({ preventScroll: true });
  };

  return (
    <ServiceSection provider="github" status={<ConnectionBadge integration={integration} />}>
      {/* Takes the focus when the control that had it is gone. */}
      <div ref={top} tabIndex={-1} className="space-y-5 outline-none">
        {status === 'not_connected' && <WithoutToken repositories={count ?? 0} />}
        <Problem integration={integration} />
        {own && (
          <dl className="max-w-2xl">
            <FactRow name="Account">{accountLabel ?? 'GitHub did not say'}</FactRow>
            <TokenFacts integration={integration} />
            {count !== undefined && (
              <FactRow name="Used for">
                {count ? <ProjectsLink repositories={count} /> : 'No repository yet'}
              </FactRow>
            )}
          </dl>
        )}
        <Notes notes={connectionState(details).notes} />

        {!isAdmin && <RoleNote what="Changing this connection" />}
        {isAdmin && (own || !needed) && (
          <div className="flex flex-wrap gap-2">
            {!needed && !replacing && (
              <Button onClick={() => setReplacing(true)}>
                {own ? 'Replace token' : 'Use a token of your own'}
              </Button>
            )}
            {replacing && !needed && (
              <Button onClick={() => setReplacing(false)}>Keep the current token</Button>
            )}
            {own && <Disconnect repositories={count ?? 0} onOpenChange={setAsking} />}
          </div>
        )}
        {isAdmin && (needed || replacing) && (
          <div className="max-w-2xl border-t border-line pt-5">
            <GithubTokenForm onConnected={onConnected} />
          </div>
        )}
      </div>
    </ServiceSection>
  );
}

const ProjectsLink = ({ repositories }: { repositories: number }) => (
  <Link to="/app/projects" className="text-accent-fg underline-offset-4 hover:underline">
    {pluralize(repositories, 'connected repository', 'connected repositories')}
  </Link>
);

/** What is missing as long as there is no token. */
function WithoutToken({ repositories }: { repositories: number }) {
  const { data: meta } = useServerMeta();
  if (repositories > 0) {
    return (
      <Notice tone="warning" className="max-w-2xl">
        New commits in {pluralize(repositories, 'connected repository', 'connected repositories')}{' '}
        cannot be read, and no decision is reported to GitHub, until somebody adds a token.
      </Notice>
    );
  }
  if (!meta) return null;
  return (
    <p className="max-w-2xl text-sm leading-6 text-ink-4">
      {meta.features.localRepositories
        ? 'Until there is a token, you can only connect repositories from the disk of this server.'
        : 'Until there is a token, no repository can be connected.'}
    </p>
  );
}

interface DisconnectProps {
  repositories: number;
  onOpenChange: (open: boolean) => void;
}

function Disconnect({ repositories, onOpenChange }: DisconnectProps) {
  const disconnect = useDisconnectIntegration();
  const { data: meta } = useServerMeta();
  const affected =
    repositories > 0
      ? `${pluralize(repositories, 'repository stays', 'repositories stay')} connected, but `
      : '';
  return (
    <ConfirmDialog
      onOpenChange={onOpenChange}
      trigger={<Button variant="danger">Disconnect</Button>}
      title="Disconnect GitHub?"
      description={
        <>
          The stored token is deleted.{' '}
          {meta?.features.githubServerToken
            ? 'This organisation may use the token of the server, so that one takes over.'
            : affected
              ? `${affected}new commits cannot be read and nothing is reported to GitHub until somebody adds a token. Finished reports stay.`
              : 'You can add another one at any time.'}{' '}
          The token stays valid until you delete it on GitHub.
        </>
      }
      confirmLabel="Disconnect GitHub"
      cancelLabel="Keep the connection"
      onConfirm={async () => {
        await disconnect.mutateAsync('github');
        toast.success('GitHub disconnected');
      }}
    />
  );
}
