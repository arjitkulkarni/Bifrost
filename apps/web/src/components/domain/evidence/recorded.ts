import type { EvidenceRecordDTO } from '@bifrost/shared';
import file from './recorded.json';

/**
 * For tests only: evidence of kinds that the reports in src/testing/fixtures do not contain. It was
 * recorded from a running API, after pushing changes with exactly these mistakes to the example
 * repositories. Never edit the file to make a test pass.
 */
export const recorded = file as unknown as Record<keyof typeof file, EvidenceRecordDTO>;
