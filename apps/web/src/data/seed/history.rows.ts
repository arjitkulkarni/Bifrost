import type { EvidenceStatus, ReleaseOutcome, Severity } from '@bifrost/shared';
import type { ContractDetails } from '../types';
import type { PersonKey } from './people';

/**
 * The shape of three months of finished work (history.customer.ts, history.checkout.ts and
 * history.delivery.ts): one row per pull request, oldest first. A row only says what
 * happened: which files changed, which checks did not pass, how the release went. history.ts
 * expands it into full evidence, and the risk model decides.
 */

export type HistoryCheck =
  | 'contract'
  | 'tests'
  | 'typecheck'
  | 'build'
  | 'environment'
  | 'preview'
  | 'migration'
  | 'security'
  | 'integration';

export interface HistoryRow {
  repo: string;
  number: number;
  title: string;
  by: PersonKey;
  /** Days ago the pull request was opened, and hours it stayed open. */
  opened: number;
  hours: number;
  files: string[];
  /** Checks that did not simply pass, with the sentence the check reported. */
  found?: Partial<
    Record<HistoryCheck, [status: EvidenceStatus, severity: Severity, summary: string]>
  >;
  /** What the contract check compared, for the rows where it found a break. */
  contract?: Partial<ContractDetails>;
  /** Collection whose stored shape changes. Adds a migration check. */
  schema?: string;
  closed?: true;
  override?: string;
  outcome?: ReleaseOutcome;
  note?: string;
}

export const row = (
  repo: string,
  number: number,
  title: string,
  by: PersonKey,
  opened: number,
  hours: number,
  files: string[],
  rest: Omit<HistoryRow, 'repo' | 'number' | 'title' | 'by' | 'opened' | 'hours' | 'files'> = {},
): HistoryRow => ({ repo, number, title, by, opened, hours, files, ...rest });

export const PREVIEW_LATE: [EvidenceStatus, Severity, string] = [
  'not_run',
  'info',
  'The preview was not ready when the checks ran.',
];
