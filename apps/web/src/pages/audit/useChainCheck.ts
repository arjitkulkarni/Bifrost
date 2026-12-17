import { useCallback, useMemo, useState } from 'react';
import type { AuditLogDTO, AuditVerifyDTO } from '@bifrost/shared';
import { useIsLive, useReadAuditChain, useVerifyAudit } from '@/data/hooks';
import type { AuditChain } from '@/data/types';
import { checkChain, isUnchanged, stateAfter, type ChainCheck, type EntryState } from './chain';
import { easeInOut, type ChainCamera } from './useChainCamera';

/**
 * Runs the check and replays it. Hashing a few hundred entries takes milliseconds, far too fast
 * to follow, so the result is computed first and the camera then travels along the chain up to
 * the point the check reached. What is shown is always the real result.
 *
 * A check reads the entries again before it starts, because only that says something about what is
 * stored now. In a live workspace the API is asked at the same time to do its own check.
 */

interface Run {
  /** What was checked. Entries that are written later do not change the result, altered ones do. */
  chain: AuditChain;
  check: ChainCheck;
  replaying: boolean;
}

/** What the API found, or why it has not said anything. */
export type ApiCheck =
  | { state: 'checking' }
  | { state: 'done'; result: AuditVerifyDTO }
  | { state: 'failed'; error: Error };

const replayTime = (entries: number) => Math.min(4200, 900 + entries * 14);

export interface ChainChecker {
  /** Null when the entries could not be read, see `problem`. */
  verify: () => Promise<{ check: ChainCheck; completed: boolean } | null>;
  /** The entries are being read again. */
  reading: boolean;
  /** While the result is replayed, the last entry it covers. New ones can arrive meanwhile. */
  replayTo: number | null;
  /** The result, once the replay is over. Null when the checked entries are no longer the same. */
  check: ChainCheck | null;
  /** Null in the sample, which has no API, and before the first check. */
  api: ApiCheck | null;
  /** Why the latest attempt could not start. */
  problem: Error | null;
  /** How an entry stands on the stage, where the replay passes from one to the next. */
  stateOf: (seq: number) => EntryState;
  /** The same after the check, for the list. Stays the same function while the replay runs. */
  resultOf: (seq: number) => EntryState;
}

export function useChainCheck(
  organizationId: string,
  entryAt: (seq: number) => AuditLogDTO | undefined,
  camera: ChainCamera,
): ChainChecker {
  const isLive = useIsLive();
  const readChain = useReadAuditChain();
  const { mutate: askApi, data, error, isPending } = useVerifyAudit();
  const [stored, setRun] = useState<Run | null>(null);
  const [reading, setReading] = useState(false);
  const [problem, setProblem] = useState<Error | null>(null);
  const { travel, jump } = camera;

  const run = useMemo(
    () => (stored && isUnchanged(organizationId, stored.chain.entries, entryAt) ? stored : null),
    [stored, organizationId, entryAt],
  );

  const verify = useCallback(async () => {
    setReading(true);
    setProblem(null);
    if (isLive) askApi();
    let chain: AuditChain;
    try {
      chain = await readChain();
    } catch (cause) {
      setProblem(cause as Error);
      setRun(null);
      return null;
    } finally {
      setReading(false);
    }
    const check = await checkChain(chain.organizationId, chain.entries, chain.earlier);
    const from = chain.entries[0]?.seq ?? 1;
    const to = check.brokenSeq ?? check.last;
    jump(from);
    setRun({ chain, check, replaying: true });
    const completed = await travel(to, { duration: replayTime(to - from + 1), ease: easeInOut });
    // Also when interrupted: grabbing the chain skips the rest of the replay.
    setRun({ chain, check, replaying: false });
    return { check, completed };
  }, [isLive, askApi, readChain, jump, travel]);

  const replaying = run?.replaying ?? false;
  const replayTo = run && replaying ? run.check.last : null;
  const check = run && !replaying ? run.check : null;
  const stateOf = (seq: number): EntryState => {
    if (!run || !replaying) return stateAfter(check, seq);
    if (seq < camera.seq) return 'matches';
    return seq === camera.seq ? 'checking' : 'unchecked';
  };

  // Its result belongs to the same moment as the one of the browser and goes with it.
  const isAsked = isLive && (run !== null || reading);
  const api = useMemo<ApiCheck | null>(() => {
    if (!isAsked) return null;
    if (isPending) return { state: 'checking' };
    if (error) return { state: 'failed', error };
    return data ? { state: 'done', result: data } : null;
  }, [isAsked, isPending, error, data]);

  const resultOf = useCallback(
    (seq: number) => {
      // The API also covers the entries that this browser has not loaded.
      const isOutside = check !== null && seq < check.first;
      return isOutside && api?.state === 'done'
        ? stateAfter(checkOfApi(api.result), seq)
        : stateAfter(check, seq);
    },
    [check, api],
  );
  return { verify, reading, replayTo, check, api, problem, stateOf, resultOf };
}

const checkOfApi = ({ checked, firstBrokenSeq }: AuditVerifyDTO) => ({
  first: 1,
  last: firstBrokenSeq === null ? checked : Infinity,
  brokenSeq: firstBrokenSeq,
});
