import type { z } from 'zod';
import { Repository } from '../../db/models';
import { AppError, badRequest } from '../../lib/errors';
import { logger } from '../../lib/logger';
import { redact } from '../ai/redact';
import { claimDelivery, finishDelivery, type DeliveryInfo } from './deliveries';
import { ignored, processed, type Outcome } from './outcome';
import {
  anyEvent,
  deploymentStatusEvent,
  parsePayload,
  pullRequestEvent,
  pushEvent,
  workflowRunEvent,
} from './payloads';
import { handlePullRequest } from './pullRequestEvents';
import { handleDeploymentStatus, handlePush, handleWorkflowRun } from './repositoryEvents';
import {
  connectedRepositories,
  hookIdOf,
  refused,
  verifySender,
  type ConnectedRepository,
  type SignedRequest,
} from './sender';

/** Receives one request from GitHub: who sent it, what it says, and whom it concerns. */

/** `isRetry` means that an earlier attempt at this delivery did not get to its end. */
type Handler = (repository: ConnectedRepository, isRetry: boolean) => Promise<Outcome>;

/** Checks the payload once; what comes back can then be applied to each repository row. */
const on =
  <S extends z.ZodType>(
    schema: S,
    handle: (event: z.output<S>, ...about: Parameters<Handler>) => Promise<Outcome>,
  ) =>
  (payload: unknown): Handler => {
    const event = schema.parse(payload);
    return (...about) => handle(event, ...about);
  };

const EVENTS = new Map<string, (payload: unknown) => Handler>([
  ['ping', () => async () => processed],
  ['pull_request', on(pullRequestEvent, handlePullRequest)],
  ['push', on(pushEvent, handlePush)],
  ['workflow_run', on(workflowRunEvent, handleWorkflowRun)],
  ['deployment_status', on(deploymentStatusEvent, handleDeploymentStatus)],
]);
const unusedEvent: Handler = async () => ignored('Bifröst does not use this event');

/** GitHub shows this next to the delivery. It does not tell who has connected the repository. */
export interface Answer {
  status: Outcome['status'] | 'duplicate';
  reason: string | null;
}
const duplicate: Answer = { status: 'duplicate', reason: 'This delivery has been handled before' };

export async function receiveFromGithub(request: SignedRequest): Promise<Answer> {
  const { header, body } = request;
  // Until this has passed, nothing in the request is more than a claim.
  const sender = await verifySender(request);

  const event = header('x-github-event') ?? '';
  const deliveryId = header('x-github-delivery') ?? '';
  if (!/^[a-z_]{1,64}$/.test(event) || !/^[\w.-]{1,100}$/.test(deliveryId)) {
    throw badRequest('The headers X-GitHub-Event and X-GitHub-Delivery are missing or malformed');
  }
  const payload = parsePayload(body, header('content-type'));
  const { action, repository } = anyEvent.parse(payload);
  if (!repository) {
    return event === 'ping' ? processed : ignored('This event is not about a repository');
  }
  const connected = await connectedRepositories(sender, repository);
  if (connected.length === 0) throw refused();

  const handle = EVENTS.get(event)?.(payload) ?? unusedEvent;
  const about = { deliveryId, event, action: action ?? null, hookId: hookIdOf(header) };
  const answers = await Promise.all(connected.map((row) => handleOnce(row, handle, about)));
  if (answers.includes(null)) {
    // GitHub marks the delivery as failed, and a redelivery finishes only what is not done yet.
    throw new AppError(
      500,
      'delivery_failed',
      'The event could not be handled completely. Redeliver it to finish the work.',
    );
  }
  const answer = (status: Answer['status']) => answers.find((given) => given?.status === status);
  return answer('processed') ?? answer('ignored') ?? duplicate;
}

/** Null when it failed. One row failing must not keep the event from the others. */
async function handleOnce(
  repository: ConnectedRepository,
  handle: Handler,
  about: Omit<DeliveryInfo, 'repositoryId' | 'organizationId'>,
): Promise<Answer | null> {
  const { _id: repositoryId, organizationId } = repository;
  const { event, deliveryId } = about;
  try {
    const claim = await claimDelivery({ ...about, repositoryId, organizationId });
    if (!claim) return duplicate;
    try {
      const outcome = await handle(repository, claim.isRetry);
      await finishDelivery(claim, outcome.status, outcome.reason);
      await markWebhook(repository, null);
      return outcome;
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      await finishDelivery(claim, 'failed', redact(reason).slice(0, 500));
      await markWebhook(
        repository,
        `An event from GitHub (${event}) could not be handled. Open the webhook on GitHub, find ${deliveryId} under "Recent deliveries" and redeliver it.`,
      );
      throw err;
    }
  } catch (err) {
    // Without the database nothing can be written down either. The claim then expires by itself.
    const context = { err, event, deliveryId, repositoryId: String(repositoryId) };
    logger.error(context, 'GitHub event could not be handled');
    return null;
  }
}

/** A signed event proves that the webhook works, whatever went wrong when it was installed. */
const markWebhook = ({ _id, organizationId }: ConnectedRepository, lastError: string | null) =>
  Repository.updateOne(
    { _id, organizationId },
    {
      $set: {
        'webhook.status': 'active',
        'webhook.lastDeliveryAt': new Date(),
        'webhook.lastError': lastError,
      },
    },
  );
