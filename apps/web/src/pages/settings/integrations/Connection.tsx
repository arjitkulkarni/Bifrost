import { CircleCheck, CircleX, KeyRound, Server, Unplug } from 'lucide-react';
import type { IntegrationDTO } from '@bifrost/shared';
import { Badge, Code } from '@/components/ui';
import { formatDateTime, formatRelativeTime } from '@/lib/format';
import { Notice } from '../Notice';
import { FactRow } from '../Section';
import { connectionState } from './details';

/** The state in two or three words. The sentences of the API next to it say the rest. */
export function ConnectionBadge({ integration }: { integration: IntegrationDTO }) {
  switch (integration.status) {
    case 'connected':
      return (
        <Badge tone="success" icon={<CircleCheck aria-hidden />}>
          Connected
        </Badge>
      );
    case 'error':
      return (
        <Badge tone="danger" icon={<CircleX aria-hidden />}>
          Not working
        </Badge>
      );
    case 'env':
      return integration.provider === 'xai' ? (
        <Badge icon={<KeyRound aria-hidden />}>Key set on the server</Badge>
      ) : (
        <Badge icon={<Server aria-hidden />}>Token of the server</Badge>
      );
    case 'not_connected':
      return (
        <Badge dashed icon={<Unplug aria-hidden />}>
          Not connected
        </Badge>
      );
  }
}

/** Sentences of the API about the state. They are written for the reader and shown as they are. */
export function Notes({ notes }: { notes: string[] }) {
  if (notes.length === 0) return null;
  return (
    <div className="max-w-2xl space-y-2 text-sm leading-6 text-ink-4">
      {notes.map((note) => (
        <p key={note}>{note}</p>
      ))}
    </div>
  );
}

/** Why a connection does not work, with what to do, in the words of the API. */
export function Problem({ integration }: { integration: IntegrationDTO }) {
  const { error } = connectionState(integration.details);
  if (integration.status !== 'error') return null;
  return (
    <Notice tone="danger" className="max-w-2xl">
      {error ?? 'The last check failed, and the API did not say why.'}
    </Notice>
  );
}

/** The facts about a token that the organisation stored itself. */
export function TokenFacts({ integration }: { integration: IntegrationDTO }) {
  const { checkedAt } = connectionState(integration.details);
  const provider = integration.provider === 'github' ? 'GitHub' : 'Vercel';
  return (
    <>
      <FactRow name="Token">
        Ends in <Code>{integration.tokenLast4!}</Code>
      </FactRow>
      {integration.connectedAt && (
        <FactRow name="Added">{formatDateTime(integration.connectedAt)}</FactRow>
      )}
      {checkedAt && (
        <FactRow name={`Last answer from ${provider}`}>
          <span title={formatDateTime(checkedAt)}>{formatRelativeTime(checkedAt)}</span>
        </FactRow>
      )}
    </>
  );
}
