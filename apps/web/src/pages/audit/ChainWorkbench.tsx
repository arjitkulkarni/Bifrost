import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { PencilLine, RotateCcw, ScanLine, SkipForward } from 'lucide-react';
import { useSearchParams } from 'react-router';
import { toast } from 'sonner';
import type { AuditLogDTO } from '@bifrost/shared';
import { Button } from '@/components/ui';
import { useIsLive, useRestoreAudit, useTamperAudit } from '@/data/hooks';
import type { AuditChain } from '@/data/types';
import { errorMessage } from '@/lib/api';
import { AuditLogTable } from './AuditLogTable';
import { ChainNotes } from './ChainNotes';
import { ChainScrubber } from './ChainScrubber';
import { ChainStage } from './ChainStage';
import { ChainStatus } from './ChainStatus';
import { DistantEntry, EntryInspector } from './EntryInspector';
import { TwoChecks } from './TwoChecks';
import { useAuditFilters } from './useAuditFilters';
import { useChainCamera } from './useChainCamera';
import { useChainCheck } from './useChainCheck';

/**
 * The entry to start with: the one from the address, otherwise a recent decision that stopped a
 * change. In the sample that is also the one most worth tampering with, because a few entries come
 * after it that a break takes down.
 */
function startingEntry(entries: readonly AuditLogDTO[], requested: number): number {
  if (Number.isInteger(requested) && requested > 0) return requested;
  return (
    entries.slice(0, -3).findLast((e) => e.metadata.decision === 'BLOCKED')?.seq ??
    entries.at(-1)!.seq
  );
}

/** The chain, the open entry and the log, which all follow the same selection. */
export function ChainWorkbench({ organizationId, entries, earlier, original }: AuditChain) {
  const isLive = useIsLive();
  const [params, setParams] = useSearchParams();
  const [selected, setSelected] = useState(() =>
    startingEntry(entries, Number(params.get('entry'))),
  );
  const [restoredSeq, setRestoredSeq] = useState<number | null>(null);
  const sectionRef = useRef<HTMLElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const skipped = useRef(false);

  const first = entries[0]!.seq;
  const last = entries.at(-1)!.seq;
  const bySeq = useMemo(() => new Map(entries.map((entry) => [entry.seq, entry])), [entries]);
  const entryAt = useCallback((seq: number) => bySeq.get(seq), [bySeq]);

  const settle = useCallback(
    (seq: number) => {
      setSelected(seq);
      setParams(
        (current) => {
          const next = new URLSearchParams(current);
          next.set('entry', String(seq));
          return next;
        },
        { replace: true, preventScrollReset: true },
      );
    },
    [setParams],
  );
  const camera = useChainCamera({ first, last }, selected, settle);
  const { verify, reading, replayTo, check, api, problem, stateOf, resultOf } = useChainCheck(
    organizationId,
    entryAt,
    camera,
  );
  const replaying = replayTo !== null;
  const filters = useAuditFilters();
  const tamper = useTamperAudit();
  const restore = useRestoreAudit();
  const { travel } = camera;

  const goTo = useCallback(
    (seq: number) => {
      settle(seq);
      // An entry before the loaded part is opened below the chain, which stays where it is.
      if (seq >= first && seq <= last) void travel(seq);
    },
    [settle, travel, first, last],
  );
  const goToFromLog = useCallback(
    (seq: number) => {
      goTo(seq);
      scrollTo(sectionRef.current);
    },
    [goTo],
  );
  const { reset } = filters;
  const showRelated = useCallback(
    ({ target }: AuditLogDTO) => {
      reset({ type: target.type, target: target.id ?? '' });
      scrollTo(logRef.current);
    },
    [reset],
  );

  const runCheck = async () => {
    setRestoredSeq(null);
    skipped.current = false;
    const outcome = await verify();
    if (!outcome) return;
    const { check: result, completed } = outcome;
    // Someone who grabbed the chain half way is looking at something: leave them there.
    if (!completed && !skipped.current) return;
    if (result.brokenSeq !== null) {
      settle(result.brokenSeq);
      void travel(result.brokenSeq);
      return;
    }
    // Rest at the end of the chain for a moment, then return to the entry that was open.
    const rested = await travel(result.last, { duration: skipped.current ? 300 : 1100 });
    if (rested && selected >= result.first) goTo(selected);
  };
  const act = async (action: () => Promise<unknown>, failed: string) => {
    try {
      await action();
    } catch (error) {
      toast.error(failed, { description: errorMessage(error) });
    }
  };

  // The log of the sample gets shorter under the page when somebody resets the workspace.
  const before = useRef(last);
  useEffect(() => {
    if (last < before.current && selected > last) goTo(last);
    before.current = last;
  }, [selected, last, goTo]);

  const entry = entryAt(selected);
  const tamperedSeq = original?.seq ?? null;
  const isBusy = reading || replaying;

  return (
    <>
      <section ref={sectionRef} aria-label="The hash chain" className="scroll-mt-20">
        <div className="flex flex-wrap items-start justify-between gap-x-8 gap-y-3 border-t border-line pt-5">
          <div className="min-w-0 flex-1 basis-80">
            <ChainStatus
              {...{ isLive, first, last, check, api, reading, problem, tamperedSeq, restoredSeq }}
              replay={replaying ? { at: camera.seq, to: replayTo } : null}
            />
          </div>
          <div className="flex flex-wrap gap-2 max-sm:*:h-9 max-sm:*:px-3 max-sm:*:text-[0.8125rem]">
            {!isLive &&
              (tamperedSeq === null ? (
                <Button
                  data-tour="tamper"
                  icon={<PencilLine aria-hidden />}
                  disabled={isBusy}
                  loading={tamper.isPending}
                  onClick={() =>
                    void act(async () => {
                      await tamper.mutateAsync({ seq: selected });
                      setRestoredSeq(null);
                    }, 'Could not alter the entry')
                  }
                >
                  Tamper with entry {selected}
                </Button>
              ) : (
                <Button
                  data-tour="restore"
                  variant={check ? 'primary' : 'secondary'}
                  icon={<RotateCcw aria-hidden />}
                  disabled={isBusy}
                  loading={restore.isPending}
                  onClick={() =>
                    void act(async () => {
                      await restore.mutateAsync();
                      setRestoredSeq(tamperedSeq);
                    }, 'Could not restore the entry')
                  }
                >
                  Restore entry {tamperedSeq}
                </Button>
              ))}
            {replaying ? (
              <Button
                icon={<SkipForward aria-hidden />}
                onClick={() => {
                  skipped.current = true;
                  camera.jump(camera.seq);
                }}
              >
                Skip to the result
              </Button>
            ) : (
              <Button
                data-tour="verify"
                variant={check ? 'secondary' : 'primary'}
                icon={<ScanLine aria-hidden />}
                loading={reading}
                onClick={() => void runCheck()}
              >
                {check ? 'Verify again' : 'Verify the chain'}
              </Button>
            )}
          </div>
        </div>

        <div className="-mx-4 sm:-mx-6 lg:mx-0">
          <ChainStage
            {...{ first, last, entryAt, camera, stateOf, replaying }}
            brokenSeq={check?.brokenSeq ?? null}
            recomputed={check?.recomputed ?? null}
            onPick={goTo}
          />
        </div>
        <ChainScrubber
          {...{ first, last, entryAt, stateOf, check, replaying }}
          seq={Math.min(last, Math.max(first, camera.seq))}
          onChange={(seq) => {
            camera.jump(seq);
            settle(seq);
          }}
        />
        {isLive && <TwoChecks first={first} check={check} api={api} isWorking={isBusy} />}
      </section>

      <div className="mt-8 border-t border-line pt-6">
        {entry ? (
          <EntryInspector
            organizationId={organizationId}
            entry={entry}
            state={resultOf(entry.seq)}
            original={original?.seq === entry.seq ? original : null}
            onShowRelated={showRelated}
          />
        ) : (
          <DistantEntry
            key={selected}
            {...{ organizationId, first, last }}
            seq={selected}
            onShowRelated={showRelated}
          />
        )}
      </div>

      <div ref={logRef} className="scroll-mt-20">
        <AuditLogTable
          filters={filters}
          stateOf={resultOf}
          selected={selected}
          onSelect={goToFromLog}
        />
      </div>

      <ChainNotes entries={entries} earlier={earlier} />
    </>
  );
}

function scrollTo(element: HTMLElement | null) {
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  element?.scrollIntoView({ block: 'start', behavior: smooth ? 'smooth' : 'auto' });
}
