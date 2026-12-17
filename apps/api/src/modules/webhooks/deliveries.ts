import { setTimeout as sleep } from 'node:timers/promises';
import type { IWebhookDelivery } from '../../db/models';
import { WebhookDelivery } from '../../db/models';
import { isDuplicateKeyError } from '../../lib/errors';

/**
 * Makes sure that a delivery is handled once for each repository row, and that one that failed can
 * be finished by a redelivery.
 *
 * The row is written before the work starts. `accepted` therefore means that somebody is working on
 * it, or that their process died: which of the two only shows with time.
 */

export type DeliveryInfo = Pick<
  IWebhookDelivery,
  'deliveryId' | 'event' | 'action' | 'hookId' | 'repositoryId' | 'organizationId'
>;
interface Claim extends Pick<IWebhookDelivery, '_id' | 'receivedAt'> {
  /** An earlier attempt failed or died, so some of its steps may be missing. */
  isRetry: boolean;
}

/** GitHub hangs up after ten seconds. Whoever started earlier than that is not coming back. */
const ABANDONED_AFTER_MS = 10_000;
/** How long a second request waits for the first one. Handling takes a fraction of this. */
const PATIENCE_MS = 2_500;

/** Null when this delivery has been dealt with. */
export async function claimDelivery(info: DeliveryInfo): Promise<Claim | null> {
  const { deliveryId, repositoryId } = info;
  const started = Date.now();
  for (;;) {
    const earlier = await WebhookDelivery.findOne({ deliveryId, repositoryId }).lean();
    const receivedAt = new Date();
    if (!earlier) {
      try {
        const { _id } = await WebhookDelivery.create({ ...info, status: 'accepted', receivedAt });
        return { _id, receivedAt, isRetry: false };
      } catch (err) {
        // The same delivery arrived twice at the same time, and the other one was faster.
        if (!isDuplicateKeyError(err)) throw err;
        continue;
      }
    }
    const { _id, status } = earlier;
    if (status === 'processed' || status === 'ignored') return null;
    const now = receivedAt.getTime();
    if (
      status === 'failed' ||
      now - earlier.receivedAt.getTime() > ABANDONED_AFTER_MS ||
      now - started > PATIENCE_MS
    ) {
      // The time identifies who works on it, so of several requests only one can take it over.
      const taken = await WebhookDelivery.updateOne(
        { _id, status, receivedAt: earlier.receivedAt },
        { $set: { status: 'accepted', receivedAt, note: null } },
      );
      if (taken.modifiedCount === 1) return { _id, receivedAt, isRetry: true };
    } else {
      await sleep(100);
    }
  }
}

export async function finishDelivery(
  { _id, receivedAt }: Claim,
  status: 'processed' | 'ignored' | 'failed',
  note: string | null,
): Promise<void> {
  await WebhookDelivery.updateOne({ _id, receivedAt }, { $set: { status, note } });
}
