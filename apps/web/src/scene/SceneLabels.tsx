/**
 * The text layer. React decides what each label says; the engine decides where it goes by
 * writing transforms straight to these elements, so moving the camera never re-renders React.
 */
import type { ReactNode, Ref } from 'react';
import { GATE_LABEL } from './graph';
import { GATE_ID } from './overlay';
import type { GateState, SceneNode, ShownStatus } from './types';

const TONE: Record<ShownStatus, { text: string; word: string; icon: string }> = {
  idle: { text: '', word: '', icon: '' },
  changed: { text: 'text-accent-fg', word: 'Changed', icon: 'M6 2.5 10 9.5H2Z' },
  affected: { text: 'text-accent-fg', word: 'Affected', icon: 'M2.5 6h6M6 3l3 3-3 3' },
  passed: { text: 'text-success-fg', word: 'Passed', icon: 'm2.5 6.5 2.5 2.5 4.5-6' },
  failed: { text: 'text-danger-fg', word: 'Failed', icon: 'm3 3 6 6M9 3 3 9' },
  warning: { text: 'text-warning-fg', word: 'Warning', icon: 'M6 2v5M6 9.6v.1' },
  unknown: { text: 'text-ink-muted', word: 'Not run', icon: 'M2.5 6h7' },
};
/** The same words for the static drawing. */
export const statusWord = (status: ShownStatus) => TONE[status].word;

const GATE_TONE: Record<GateState, ShownStatus> = {
  idle: 'idle',
  ready: 'passed',
  warning: 'warning',
  incomplete: 'unknown',
  blocked: 'failed',
};

export const StatusWord = ({ status, children }: { status: ShownStatus; children?: ReactNode }) => {
  const { text, word, icon } = TONE[status];
  return (
    <span className={`inline-flex items-center gap-1 font-medium ${text}`}>
      <svg viewBox="0 0 12 12" width="10" height="10" aria-hidden="true">
        <path
          d={icon}
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
      {children ?? word}
    </span>
  );
};

/** A paper-coloured outline keeps small text readable where it crosses arcs and arches. */
const HALO = {
  textShadow: [0, 45, 90, 135, 180, 225, 270, 315]
    .map((deg) => (deg * Math.PI) / 180)
    .map((a) => `${(Math.cos(a) * 1.6).toFixed(1)}px ${(Math.sin(a) * 1.6).toFixed(1)}px 1px`)
    .concat('0 0 5px', '0 0 7px')
    .map((shadow) => `${shadow} var(--scene-bg, var(--bf-bg))`)
    .join(),
};
const LABEL = 'absolute left-0 top-0 whitespace-nowrap text-center text-xs leading-tight opacity-0';
const LEADER =
  'after:absolute after:left-1/2 after:top-full after:mt-0.5 after:h-[var(--leader,0)] after:w-px after:bg-ink-muted/45';

export interface SceneLabelsProps {
  nodes: readonly SceneNode[];
  shown: ReadonlyMap<string, ShownStatus>;
  gate: GateState;
  /** Distance per node the current change reaches; empty when nothing is selected. */
  hops: ReadonlyMap<string, number>;
  /** Hovered or selected node, which also shows where it lives. */
  detailed: string | null;
  layers?: readonly string[];
  rootRef: Ref<HTMLDivElement>;
}

export function SceneLabels(props: SceneLabelsProps) {
  const { nodes, shown, gate, hops, detailed, layers, rootRef } = props;
  return (
    <div
      ref={rootRef}
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 select-none overflow-hidden"
    >
      {layers?.map((name) => (
        <span
          key={name}
          data-caption=""
          className="absolute left-0 top-0 origin-top-left whitespace-nowrap text-[20px] font-medium leading-none tracking-tight text-ink-muted opacity-0"
        >
          {name}
        </span>
      ))}
      {nodes.map((n) => {
        const status = shown.get(n.id) ?? 'idle';
        const aside = hops.size > 0 && !hops.has(n.id) && detailed !== n.id;
        return (
          <div key={n.id} data-node={n.id} style={HALO} className={`${LABEL} ${LEADER}`}>
            {status === 'affected' ? (
              <StatusWord status={status}>{n.label}</StatusWord>
            ) : (
              <div className={aside ? 'text-ink-muted' : 'font-medium text-ink'}>{n.label}</div>
            )}
            {status !== 'idle' && status !== 'affected' && (
              <div className="text-2xs leading-tight">
                <StatusWord status={status} />
              </div>
            )}
            {detailed === n.id && n.sublabel && (
              <div className="font-mono text-[10px] text-ink-muted">{n.sublabel}</div>
            )}
          </div>
        );
      })}
      <div
        data-node={GATE_ID}
        className={`${LABEL} rounded-md border border-line bg-surface px-2 py-1 shadow-card`}
      >
        {gate !== 'idle' && <StatusWord status={GATE_TONE[gate]}>{GATE_LABEL[gate]}</StatusWord>}
      </div>
    </div>
  );
}
