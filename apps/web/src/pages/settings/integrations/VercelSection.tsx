import { useRef, useState } from 'react';
import { toast } from 'sonner';
import type { IntegrationDTO, RepositoryDTO } from '@bifrost/shared';
import { Button, Code, ConfirmDialog } from '@/components/ui';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import { useDisconnectIntegration, useServerMeta } from '@/data/hooks';
import { FactRow } from '../Section';
import { useReturnFocus } from '../useReturnFocus';
import { ConnectionBadge, Notes, Problem, TokenFacts } from './Connection';
import { connectionState, vercelSettings } from './details';
import { ServiceSection } from './services';
import { VercelForm, type TokenInUse } from './VercelForm';

export interface VercelSectionProps {
  integration: IntegrationDTO;
  /** Undefined while they load, or when they could not be loaded. */
  repositories: RepositoryDTO[] | undefined;
}

const COMPARED_WITHOUT =
  'Until then, the variables a change needs are only compared with bifrost.config.json.';

export function VercelSection({ integration, repositories }: VercelSectionProps) {
  const isAdmin = useIsAdmin();
  const [editing, setEditing] = useState(false);
  const [asking, setAsking] = useState(false);
  const top = useRef<HTMLDivElement>(null);
  useReturnFocus(asking, top);

  const { status, tokenLast4, details } = integration;
  const settings = vercelSettings(details);
  const inUse: TokenInUse = tokenLast4 ? 'own' : status === 'not_connected' ? 'none' : 'server';
  const mapped = Object.entries(settings.projects);

  const close = () => {
    setEditing(false);
    top.current?.focus({ preventScroll: true });
  };

  return (
    <ServiceSection provider="vercel" status={<ConnectionBadge integration={integration} />}>
      {/* Takes the focus when the control that had it is gone. */}
      <div ref={top} tabIndex={-1} className="space-y-5 outline-none">
        <Problem integration={integration} />
        {inUse === 'own' && (
          <dl className="max-w-2xl">
            <FactRow name="Team">
              {settings.teamId ? <Code wrap>{settings.teamId}</Code> : 'None, a personal account'}
            </FactRow>
            <TokenFacts integration={integration} />
          </dl>
        )}
        <Notes notes={connectionState(details).notes} />

        {!editing && inUse !== 'none' && mapped.length > 0 && (
          <Mapping entries={mapped} repositories={repositories} />
        )}
        {!editing && (inUse === 'none' || mapped.length === 0) && (
          <p className="max-w-2xl text-sm leading-6 text-ink-4">
            {inUse === 'none'
              ? `To compare, Bifröst needs a token and the project of each repository. ${COMPARED_WITHOUT}`
              : `Nothing is compared yet, because no repository has a Vercel project. ${COMPARED_WITHOUT}`}
          </p>
        )}

        {!isAdmin && <RoleNote what="Changing this connection" />}
        {isAdmin && !editing && (
          <div className="flex flex-wrap gap-2">
            <Button onClick={() => setEditing(true)}>
              {inUse === 'none'
                ? 'Connect Vercel'
                : mapped.length === 0
                  ? 'Choose projects'
                  : 'Change token or projects'}
            </Button>
            {inUse === 'own' && <Disconnect onOpenChange={setAsking} />}
          </div>
        )}
        {isAdmin && editing && (
          <div className="max-w-2xl border-t border-line pt-5">
            <VercelForm
              inUse={inUse}
              settings={settings}
              repositories={repositories}
              onSaved={close}
              onCancel={close}
            />
          </div>
        )}
      </div>
    </ServiceSection>
  );
}

interface MappingProps {
  entries: Array<[repoKey: string, project: string]>;
  repositories: RepositoryDTO[] | undefined;
}

function Mapping({ entries, repositories }: MappingProps) {
  const connected = new Set(repositories?.map((r) => r.repoKey));
  return (
    <dl className="max-w-2xl" aria-label="Projects on Vercel">
      {entries.map(([repoKey, project]) => (
        <FactRow key={repoKey} name={<span className="[overflow-wrap:anywhere]">{repoKey}</span>}>
          <Code wrap>{project}</Code>
          {repositories && !connected.has(repoKey) && (
            <span className="text-ink-muted"> The repository is no longer connected.</span>
          )}
        </FactRow>
      ))}
    </dl>
  );
}

function Disconnect({ onOpenChange }: { onOpenChange: (open: boolean) => void }) {
  const disconnect = useDisconnectIntegration();
  const { data: meta } = useServerMeta();
  return (
    <ConfirmDialog
      onOpenChange={onOpenChange}
      trigger={<Button variant="danger">Disconnect</Button>}
      title="Disconnect Vercel?"
      description={
        <>
          The stored token is deleted, together with the list of projects.{' '}
          {meta?.features.vercelServerToken
            ? 'This organisation may use the token of the server, so you can choose projects again afterwards.'
            : 'The variables a change needs are then only compared with bifrost.config.json.'}{' '}
          The token stays valid until you delete it on Vercel.
        </>
      }
      confirmLabel="Disconnect Vercel"
      cancelLabel="Keep the connection"
      onConfirm={async () => {
        await disconnect.mutateAsync('vercel');
        toast.success('Vercel disconnected');
      }}
    />
  );
}
