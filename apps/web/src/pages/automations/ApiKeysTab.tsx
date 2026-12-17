import { useRef, useState } from 'react';
import { KeyRound, Plus } from 'lucide-react';
import { toast } from 'sonner';
import type { ApiKeyDTO } from '@bifrost/shared';
import {
  Badge,
  Button,
  Code,
  ConfirmDialog,
  EmptyState,
  ErrorState,
  Panel,
  Skeleton,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import { useApiKeys, useIsLive, useRevokeApiKey } from '@/data/hooks';
import { formatDate, formatRelativeTime, pluralize } from '@/lib/format';
import { SourceNote } from '../settings/SourceNote';
import { useReturnFocus } from '../settings/useReturnFocus';
import { SCOPES } from './catalog';
import { CreateKeyDialog } from './CreateKeyDialog';

const DAY = 86_400_000;

export function ApiKeysTab() {
  const keys = useApiKeys();
  const isLive = useIsLive();
  const revoke = useRevokeApiKey();
  const [creating, setCreating] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const createButton = useRef<HTMLButtonElement>(null);
  useReturnFocus(creating || revoking, createButton);
  const add = (
    <Button
      ref={createButton}
      variant="primary"
      size="sm"
      icon={<Plus aria-hidden />}
      onClick={() => setCreating(true)}
    >
      Create key
    </Button>
  );

  return (
    <div className="space-y-5">
      {!isLive && (
        <SourceNote kind="sample">
          keys, recognisable by <code className="text-ink-2">bfk_sample_</code>. They exist in this
          browser only, so the API rejects them. Sign in to create keys that work.
        </SourceNote>
      )}

      <Panel
        title="API keys"
        description="Let a script or an automation act without a person signing in."
        actions={add}
        padded={false}
      >
        {keys.isError ? (
          <ErrorState
            title="Could not load the API keys"
            error={keys.error}
            onRetry={() => void keys.refetch()}
          />
        ) : !keys.data ? (
          <div aria-busy className="space-y-5 p-5">
            <Skeleton className="h-9" />
            <Skeleton className="h-9" />
          </div>
        ) : keys.data.length === 0 ? (
          <EmptyState
            icon={<KeyRound aria-hidden />}
            title="No API keys"
            description="Create one to see how a key is scoped, shown once and revoked."
            action={add}
          />
        ) : (
          <Table label="API keys">
            <THead>
              <TR>
                <TH>Name</TH>
                <TH className="max-md:hidden">May do</TH>
                <TH className="max-md:hidden">Last used</TH>
                <TH className="max-md:hidden">Expires</TH>
                <TH>
                  <span className="sr-only">Actions</span>
                </TH>
              </TR>
            </THead>
            <TBody>
              {keys.data.map((key) => (
                <TR key={key.id}>
                  <TD className="wrap-anywhere md:min-w-48">
                    <p className="font-medium text-ink">{key.name}</p>
                    <Code className="mt-1">{`${key.prefix}...`}</Code>
                    {/* Phones have room for two columns, and one of them has to be the button. */}
                    <div className="mt-2 space-y-1 text-[0.8125rem] leading-5 md:hidden">
                      <Scopes of={key} />
                      <p className="text-ink-muted">
                        Last used: {key.lastUsedAt ? formatRelativeTime(key.lastUsedAt) : 'never'}
                      </p>
                      <p className="text-ink-muted">
                        Expires: {key.expiresAt ? formatDate(key.expiresAt) : 'never'}
                      </p>
                    </div>
                  </TD>
                  <TD className="min-w-56 max-md:hidden">
                    <Scopes of={key} />
                  </TD>
                  <TD className="whitespace-nowrap text-ink-muted max-md:hidden">
                    {key.lastUsedAt ? formatRelativeTime(key.lastUsedAt) : 'Never'}
                  </TD>
                  <TD className="whitespace-nowrap max-md:hidden">
                    <Expiry apiKey={key} />
                  </TD>
                  <TD align="right" className="max-md:align-top">
                    <ConfirmDialog
                      onOpenChange={setRevoking}
                      trigger={
                        <Button size="sm" variant="danger">
                          Revoke
                          <span className="sr-only"> {key.name}</span>
                        </Button>
                      }
                      title={`Revoke the key ${key.name}?`}
                      description="Anything that uses it is refused from its next request on. A revoked key cannot be brought back."
                      confirmLabel="Revoke key"
                      onConfirm={async () => {
                        await revoke.mutateAsync(key.id);
                        toast.success(`${key.name} revoked`);
                      }}
                    />
                  </TD>
                </TR>
              ))}
            </TBody>
          </Table>
        )}
      </Panel>

      <CreateKeyDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}

const Scopes = ({ of: { scopes } }: { of: ApiKeyDTO }) => (
  <ul className="space-y-0.5">
    {scopes.map((scope) => (
      <li key={scope} title={scope}>
        {SCOPES[scope]}
      </li>
    ))}
  </ul>
);

function Expiry({ apiKey: { expiresAt } }: { apiKey: ApiKeyDTO }) {
  if (!expiresAt) return <span className="text-ink-muted">Never</span>;
  const days = Math.ceil((Date.parse(expiresAt) - Date.now()) / DAY);
  if (days <= 0) return <Badge tone="danger">Expired</Badge>;
  return (
    <>
      {formatDate(expiresAt)}
      <span className="block text-[0.8125rem] text-ink-muted">in {pluralize(days, 'day')}</span>
    </>
  );
}
