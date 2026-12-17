import { useCallback } from 'react';
import type { AuditLogDTO } from '@bifrost/shared';
import type { EntryState } from './chain';
import { BlankBlock, ChainBlock, EarlierBlock, MissingBlock, NextBlock } from './ChainBlock';
import type { ChainCamera } from './useChainCamera';
import './chain.css';

/** Blocks drawn on each side of the middle. Anything further away is outside the stage. */
const BEHIND = 5;
const AHEAD = 4;
const OFFSETS = Array.from({ length: BEHIND + 1 + AHEAD }, (_, i) => i - BEHIND);

export interface ChainStageProps {
  /** Numbers of the first and the last entry that are loaded. */
  first: number;
  last: number;
  entryAt: (seq: number) => AuditLogDTO | undefined;
  camera: ChainCamera;
  stateOf: (seq: number) => EntryState;
  brokenSeq: number | null;
  /** The broken entry's hash as it comes out now, to set against what the next block expects. */
  recomputed: string | null;
  replaying: boolean;
  onPick: (seq: number) => void;
}

/**
 * The chain itself. Hidden from assistive technology: the slider under it reads the same entry
 * names and states, and the result is announced as text.
 */
export function ChainStage({
  first,
  last,
  entryAt,
  camera,
  stateOf,
  brokenSeq,
  recomputed,
  replaying,
  onPick,
}: ChainStageProps) {
  const around = OFFSETS.map((offset) => ({ offset, seq: camera.seq + offset }));
  const loaded = around.filter(({ seq }) => seq >= first && seq <= last);
  const isInView = (seq: number) => around.some((place) => place.seq === seq);
  const afterBreak = (seq: number) => (brokenSeq !== null && seq > brokenSeq ? seq - brokenSeq : 0);

  const blankState = (offset: number): EntryState =>
    !replaying ? 'unchecked' : offset < 0 ? 'matches' : offset === 0 ? 'checking' : 'unchecked';

  const { wasDragged } = camera;
  const pick = useCallback(
    (seq: number) => {
      if (!wasDragged()) onPick(seq);
    },
    [wasDragged, onPick],
  );

  return (
    <div ref={camera.stageRef} aria-hidden className="chain-stage" {...camera.dragHandlers}>
      <div className="chain-row">
        {camera.fast ? (
          // Blocks without text that keep their colour and only ever move. Redrawing ten
          // readable ones while the chain flies past is more than a browser can do in time.
          loaded.map(({ offset }) => (
            <BlankBlock key={offset} offset={offset} state={blankState(offset)} />
          ))
        ) : (
          <>
            {first > 1 && isInView(first - 1) && <EarlierBlock seq={first - 1} />}
            {loaded.map(({ seq }) => {
              const entry = entryAt(seq);
              return entry ? (
                <ChainBlock
                  key={seq}
                  entry={entry}
                  state={stateOf(seq)}
                  after={afterBreak(seq)}
                  hash={seq === brokenSeq && recomputed ? recomputed : entry.hash}
                  onPick={pick}
                />
              ) : (
                <MissingBlock key={seq} seq={seq} after={afterBreak(seq)} />
              );
            })}
            {isInView(last + 1) && (
              <NextBlock
                seq={last + 1}
                previous={entryAt(last)?.hash ?? ''}
                after={afterBreak(last + 1)}
              />
            )}
          </>
        )}
        <div className="chain-gate" data-open={replaying || undefined} />
      </div>
    </div>
  );
}
