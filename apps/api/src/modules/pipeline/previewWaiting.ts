import type { Types } from 'mongoose';
import { EvidenceRecord, type IDeployment } from '../../db/models';
import { ofRun } from './evidence';

const REASONS: Partial<Record<IDeployment['state'], string>> = {
  pending: 'The preview deployment of this commit is still being built.',
  failure: 'The preview deployment of this commit failed, so there was nothing to request.',
  error:
    'The preview deployment of this commit ended with an error, so there was nothing to request.',
};

/** A check without a result tells what it waits for. That changes no result and no decision. */
export async function describeWaitingPreview(
  run: { _id: Types.ObjectId; organizationId: Types.ObjectId },
  { state }: Pick<IDeployment, 'state'>,
): Promise<void> {
  const summary = REASONS[state];
  if (!summary) return;
  await EvidenceRecord.updateOne(
    { ...ofRun(run), executor: 'preview', status: 'not_run' },
    { $set: { summary } },
  );
}
