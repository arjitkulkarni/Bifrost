import type { Types } from 'mongoose';
import { getConfig } from '../../config/env';

/** Where people read the report. Outbound events carry it, so that a message can link to it. */
export const reportUrl = (pullRequestId: Types.ObjectId | string): string =>
  `${getConfig().APP_URL.replace(/\/+$/, '')}/app/pull-requests/${String(pullRequestId)}`;

/** Enough of a commit id to recognise it in a sentence. */
export const shortSha = (sha: string): string => sha.slice(0, 7);
