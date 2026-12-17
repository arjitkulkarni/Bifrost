import type { CSSProperties, ReactNode } from 'react';
import type { Mark } from '../icons';
import { DECISIONS, RESULTS } from '../recorded';
import { REACHED } from './steps';

/**
 * A small drawing for each sheet, made from the recorded numbers. It draws itself when the sheet
 * stands up (pipeline.css), in the order of --n.
 */
const n = (order: number) => ({ '--n': order }) as CSSProperties;

const Frame = ({ children }: { children: ReactNode }) => (
  <svg viewBox="0 0 96 40" className="pl-picture">
    {children}
  </svg>
);

/** Added and removed lines of the four files. */
const FILES = [
  [8, 6],
  [2, 2],
  [5, 5],
  [17, 0],
] as const;

const TONE: Record<Mark, string> = {
  passed: 'pl-good',
  failed: 'pl-bad',
  warning: 'pl-warn',
  unknown: 'pl-quiet',
};

/** Parts that the change reaches after one, two and three steps. */
const HOPS = [1, 2, 3].map((step) =>
  REACHED.filter(([steps]) => steps === step).reduce((sum, [, , files]) => sum + files.length, 0),
);
const dots = (column: number) => {
  const count = HOPS[column]!;
  return Array.from({ length: count }, (_, i) => ({
    x: 36 + column * 24,
    y: 20 + (i - (count - 1) / 2) * 10,
  }));
};

/** The planned checks: commands first, and then what is only read. */
const PLANNED = [...RESULTS].sort((a, b) => Number(!a.command) - Number(!b.command));

/** Two repositories, and the one call between them. */
const LEFT = [
  [10, 8],
  [10, 32],
  [32, 20],
] as const;
const RIGHT = [
  [64, 20],
  [86, 8],
  [86, 32],
] as const;

/** Length of the half circle, so that a score can be a part of it. */
const ARC = Math.PI * 30;

export const PICTURES: Record<string, ReactNode> = {
  receive: (
    <Frame>
      {FILES.map(([added, removed], i) => (
        <g key={i} className="pl-grow" style={n(i)}>
          <rect x="14" y={3 + i * 9.5} width={added * 4} height="5" rx="1.5" className="pl-good" />
          <rect
            x={15.5 + added * 4}
            y={3 + i * 9.5}
            width={removed * 4}
            height="5"
            rx="1.5"
            className="pl-bad"
          />
        </g>
      ))}
    </Frame>
  ),
  read: (
    <Frame>
      {[LEFT, RIGHT].map((side, s) => (
        <path
          key={s}
          pathLength={1}
          d={`M${side.map((p) => p.join(' ')).join('L')}Z`}
          className="pl-draw pl-quiet"
          style={n(s)}
        />
      ))}
      <path pathLength={1} d="M32 20H64" className="pl-draw pl-own pl-thick" style={n(4)} />
      {[...LEFT, ...RIGHT].map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r="4" className="pl-pop pl-own" style={n(i)} />
      ))}
    </Frame>
  ),
  trace: (
    <Frame>
      {HOPS.flatMap((_, column) => {
        const from = column ? dots(column - 1) : [{ x: 12, y: 20 }];
        return dots(column).map((to, i) => {
          const start = from[Math.floor((i * from.length) / HOPS[column]!)]!;
          return (
            <g key={`${column}${i}`}>
              <path
                pathLength={1}
                d={`M${start.x} ${start.y}L${to.x} ${to.y}`}
                className="pl-draw pl-quiet"
                style={n(column * 3)}
              />
              <circle
                cx={to.x}
                cy={to.y}
                r="3"
                className="pl-pop pl-own"
                style={n(column * 3 + 2)}
              />
            </g>
          );
        });
      })}
      <circle cx="12" cy="20" r="5.5" className="pl-pop pl-own" style={n(0)} />
    </Frame>
  ),
  plan: (
    <Frame>
      {PLANNED.map((r, i) => (
        <rect
          key={r.id}
          x={21 + (i % 3) * 20}
          y={2 + Math.floor(i / 3) * 13}
          width="14"
          height="9"
          rx="2"
          className={`pl-pop ${r.command ? 'pl-own' : 'pl-outline'}`}
          style={n(i)}
        />
      ))}
    </Frame>
  ),
  check: (
    <Frame>
      {RESULTS.map((r, i) => (
        <rect
          key={r.id}
          x={21 + (i % 3) * 20}
          y={2 + Math.floor(i / 3) * 13}
          width="14"
          height="9"
          rx="2"
          className={`pl-pop ${TONE[r.renamed[0]]}`}
          style={n(i)}
        />
      ))}
    </Frame>
  ),
  decide: (
    <Frame>
      <path d="M18 36a30 30 0 0 1 60 0" className="pl-quiet pl-arc" />
      <path
        d="M18 36a30 30 0 0 1 60 0"
        className="pl-bad pl-arc pl-fill"
        style={
          {
            strokeDasharray: `${(ARC * DECISIONS.renamed.score) / 100} ${ARC}`,
            '--arc': ARC,
          } as CSSProperties
        }
      />
      <path d="m42 24 12 12M54 24 42 36" className="pl-bad pl-pop pl-stroke" style={n(6)} />
    </Frame>
  ),
  approve: (
    <Frame>
      <path d="M12 35H84" className="pl-quiet pl-stroke-thin" />
      <path
        pathLength={1}
        d="M16 29C22 8 30 3 29 12S20 33 29 26s9-12 12-9-5 11 1 10 7-11 11-9-4 10 2 9 6-7 10-7 2 6 14 2"
        className="pl-draw pl-slow pl-good pl-thick"
        style={n(1)}
      />
    </Frame>
  ),
  record: (
    <Frame>
      {[0, 1, 2, 3].map((i) => (
        <g key={i}>
          {i > 0 && (
            <path
              pathLength={1}
              d={`M${i * 24 - 3} 20h6`}
              className="pl-draw pl-own pl-thick"
              style={n(i * 2)}
            />
          )}
          <rect
            x={5 + i * 24}
            y="12"
            width="14"
            height="16"
            rx="3"
            className={`pl-pop ${i === 3 ? 'pl-warn' : 'pl-own'}`}
            style={n(i * 2 + 1)}
          />
        </g>
      ))}
    </Frame>
  ),
};
