import { useRef, useState } from 'react';
import { Plus, Webhook } from 'lucide-react';
import { toast } from 'sonner';
import type { OutboundWebhookDTO } from '@bifrost/shared';
import { Button, ConfirmDialog, EmptyState, ErrorState, Panel, Skeleton } from '@/components/ui';
import { useDeleteWebhook, useIsLive, useWebhooks } from '@/data/hooks';
import { cn } from '@/lib/cn';
import { SourceNote } from '../settings/SourceNote';
import { useReturnFocus } from '../settings/useReturnFocus';
import { EVENT_TYPES, EVENTS } from './catalog';
import { TestRequestDialog } from './TestRequestDialog';
import { WebhookDialog } from './WebhookDialog';
import { WEBHOOK_GRID, WebhookRow } from './WebhookRow';

export function WebhooksTab() {
  const webhooks = useWebhooks();
  const isLive = useIsLive();
  // `undefined` is closed, null is a new webhook.
  const [editing, setEditing] = useState<OutboundWebhookDTO | null | undefined>(undefined);
  const [testing, setTesting] = useState<OutboundWebhookDTO | null>(null);
  const [deleting, setDeleting] = useState<OutboundWebhookDTO | null>(null);
  const remove = useDeleteWebhook();
  const addButton = useRef<HTMLButtonElement>(null);
  useReturnFocus(editing !== undefined || testing !== null || deleting !== null, addButton);
  const add = (
    <Button
      ref={addButton}
      variant="primary"
      size="sm"
      icon={<Plus aria-hidden />}
      onClick={() => setEditing(null)}
    >
      Add webhook
    </Button>
  );

  return (
    <div className="space-y-5">
      {!isLive && (
        <SourceNote kind="sample">
          webhooks, saved in this browser, so no request is ever sent. In your own workspace the API
          signs and delivers them, and tries again when a receiver does not answer.
        </SourceNote>
      )}

      <Panel
        title="Webhooks"
        description="Tick an event to send it, clear it to stop. Changes are saved as you make them."
        actions={add}
        padded={false}
      >
        {webhooks.isError ? (
          <ErrorState
            title="Could not load the webhooks"
            error={webhooks.error}
            onRetry={() => void webhooks.refetch()}
          />
        ) : !webhooks.data ? (
          <div aria-busy className="space-y-6 p-5">
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
            <Skeleton className="h-12" />
          </div>
        ) : webhooks.data.length === 0 ? (
          <EmptyState
            icon={<Webhook aria-hidden />}
            title="No webhooks"
            description="Add one to see what a chat channel, a ticket system or an n8n workflow would receive."
            action={add}
          />
        ) : (
          <>
            <div
              aria-hidden
              className={cn(
                WEBHOOK_GRID,
                'border-b border-line bg-surface-2 px-5 py-2 text-[0.8125rem] leading-4 font-medium text-ink-muted max-xl:hidden',
              )}
            >
              <span>Receiver</span>
              {EVENT_TYPES.map((type) => (
                <span key={type} title={EVENTS[type].when} className="text-center">
                  {EVENTS[type].label}
                </span>
              ))}
              <span className="text-center">Active</span>
              <span />
            </div>
            <ul className="divide-y divide-line">
              {webhooks.data.map((webhook) => (
                <WebhookRow
                  key={webhook.id}
                  webhook={webhook}
                  onEdit={() => setEditing(webhook)}
                  onTest={() => setTesting(webhook)}
                  onDelete={() => setDeleting(webhook)}
                />
              ))}
            </ul>
          </>
        )}
      </Panel>

      <WebhookDialog
        open={editing !== undefined}
        onOpenChange={(open) => !open && setEditing(undefined)}
        webhook={editing ?? null}
      />
      <TestRequestDialog webhook={testing} onClose={() => setTesting(null)} />
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={`Delete the webhook ${deleting?.name ?? ''}?`}
        description="Its signing secret stops working and it receives no further events. To stop it for a while, switch it off instead."
        confirmLabel="Delete webhook"
        onConfirm={async () => {
          if (!deleting) return;
          await remove.mutateAsync(deleting.id);
          toast.success(`${deleting.name} deleted`);
        }}
      />
    </div>
  );
}
