import { EllipsisVertical, Pencil, Send, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import type { OutboundEventType, OutboundWebhookDTO } from '@bifrost/shared';
import {
  Badge,
  Button,
  Checkbox,
  DropdownMenu,
  DropdownMenuItem,
  IconButton,
  Switch,
} from '@/components/ui';
import { useIsLive, useUpdateWebhook } from '@/data/hooks';
import { errorMessage } from '@/lib/api';
import { cn } from '@/lib/cn';
import { formatRelativeTime, pluralize } from '@/lib/format';
import { EVENT_TYPES, EVENTS } from './catalog';

/** Shared with the heading row, so that the event columns line up on wide screens. */
export const WEBHOOK_GRID =
  'grid gap-x-4 gap-y-4 xl:grid-cols-[minmax(0,1fr)_repeat(6,4.5rem)_4.5rem_7.75rem] xl:items-center xl:gap-x-2';

export interface WebhookRowProps {
  webhook: OutboundWebhookDTO;
  onEdit: () => void;
  onTest: () => void;
  onDelete: () => void;
}

/** One receiver. Wide screens show a row of a matrix, narrow ones a block with named boxes. */
export function WebhookRow({ webhook, onEdit, onTest, onDelete }: WebhookRowProps) {
  const update = useUpdateWebhook();
  // Show the choice at once; if the workspace refuses it, the old state comes back.
  const shown = update.isPending ? { ...webhook, ...update.variables.patch } : webhook;

  const save = (patch: Partial<Pick<OutboundWebhookDTO, 'events' | 'active'>>) =>
    update.mutate(
      { id: webhook.id, patch },
      {
        onError: (error) =>
          toast.error(`Could not change ${webhook.name}`, { description: errorMessage(error) }),
      },
    );
  const toggle = (type: OutboundEventType, on: boolean) =>
    save({ events: EVENT_TYPES.filter((t) => (t === type ? on : shown.events.includes(t))) });

  return (
    <li aria-label={webhook.name} className={cn(WEBHOOK_GRID, 'px-4 py-4 sm:px-5')}>
      <div className="min-w-0">
        <p className="flex flex-wrap items-center gap-x-2 font-medium text-ink">
          {webhook.name}
          {!shown.active && <Badge dashed>Paused</Badge>}
        </p>
        <p className="truncate font-mono text-[0.8125rem] text-ink-muted" title={webhook.url}>
          {webhook.url.replace(/^https?:\/\//, '')}
        </p>
        <p className="mt-0.5 text-[0.8125rem] text-ink-muted">
          <Delivery webhook={webhook} />
        </p>
      </div>

      <fieldset className="grid grid-cols-1 gap-x-4 gap-y-3 min-[24rem]:grid-cols-2 sm:grid-cols-3 xl:contents">
        <legend className="sr-only">Events sent to {webhook.name}</legend>
        {EVENT_TYPES.map((type) => (
          <div key={type} className="xl:grid xl:justify-center">
            <Checkbox
              checked={shown.events.includes(type)}
              onCheckedChange={(on) => toggle(type, on)}
              label={EVENTS[type].label}
              className="xl:p-2 xl:[&>span:last-child]:sr-only"
            />
          </div>
        ))}
      </fieldset>

      <div className="flex items-center justify-between gap-3 xl:contents">
        <div className="xl:grid xl:justify-center">
          <Switch
            checked={shown.active}
            onCheckedChange={(active) => save({ active })}
            label="Active"
            className="xl:[&>span:last-child]:sr-only"
          />
        </div>
        <div className="flex items-center justify-end gap-1">
          <Button size="sm" icon={<Send aria-hidden />} onClick={onTest} data-tour="test-webhook">
            Test
            <span className="sr-only"> {webhook.name}</span>
          </Button>
          <DropdownMenu
            trigger={
              <IconButton label={`More actions for ${webhook.name}`} size="sm">
                <EllipsisVertical aria-hidden />
              </IconButton>
            }
          >
            <DropdownMenuItem icon={<Pencil aria-hidden />} onSelect={onEdit}>
              Edit
            </DropdownMenuItem>
            <DropdownMenuItem tone="danger" icon={<Trash2 aria-hidden />} onSelect={onDelete}>
              Delete
            </DropdownMenuItem>
          </DropdownMenu>
        </div>
      </div>
    </li>
  );
}

/** The last attempt. In the sample this is made-up history, and it says so. */
function Delivery({ webhook }: { webhook: OutboundWebhookDTO }) {
  const { lastDeliveryStatus: status, lastDeliveryAt: at, failureCount } = webhook;
  const delivery = useIsLive() ? 'Last delivery' : 'Sample delivery';
  // Without an answer there is no status, but there was an attempt.
  if (at === null && status === null) return 'No deliveries';
  if (status !== null && status < 400)
    return `${delivery} answered ${status}, ${formatRelativeTime(at)}`;
  return (
    <span className="text-danger-fg">
      {delivery} {status === null ? 'got no answer' : `failed with ${status}`},{' '}
      {formatRelativeTime(at)} ({pluralize(failureCount, 'failure')} in a row)
    </span>
  );
}
