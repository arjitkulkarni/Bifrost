import type { RiskPolicy } from '@bifrost/shared';
import { DECISION_LOOK, Switch } from '@/components/ui';
import { cn } from '@/lib/cn';
import { useWidth } from '../useWidth';
import type { PullPreview } from './openPulls';
import './scale.css';

type Limits = Pick<RiskPolicy, 'bands' | 'warnAtScore' | 'blockAtScore'>;

interface ScoreScaleProps {
  limits: Limits;
  onChange: (limits: Partial<Limits>) => void;
  /** Open pull requests, drawn on the scale at their score under the draft. */
  pulls: readonly PullPreview[];
  disabled: boolean;
}

const ZONES = [
  { label: 'Low', bar: 'bg-success-tint border-success-strong' },
  { label: 'Moderate', bar: 'bg-warning-tint border-warning' },
  { label: 'High', bar: 'bg-orange-tint border-orange' },
  { label: 'Critical', bar: 'bg-danger-tint border-danger' },
] as const;

const DOT = {
  READY: 'bg-success-strong',
  READY_WITH_WARNINGS: 'bg-warning',
  BLOCKED: 'bg-danger',
  INCOMPLETE: 'border-2 border-ink-muted bg-surface',
} as const;

/**
 * One scale from 0 to 100 with every limit on it. The band limits name a score; the two decision
 * limits act on it. A handle stops at its neighbour, so the limits can never cross.
 */
export function ScoreScale({ limits, onChange, pulls, disabled }: ScoreScaleProps) {
  const { bands, warnAtScore: warn, blockAtScore: block } = limits;
  const edges = [0, bands.moderate, bands.high, bands.critical, 100];
  const setBand = (key: keyof typeof bands, value: number) =>
    onChange({ bands: { ...bands, [key]: value } });

  return (
    <div className="pb-1">
      <div className="mx-3">
        <div aria-hidden className="relative h-5 text-xs text-ink-muted">
          {ZONES.map(({ label }, i) =>
            edges[i + 1]! - edges[i]! >= 8 ? (
              <span
                key={label}
                className="absolute truncate text-center"
                style={{ left: `${edges[i]}%`, width: `${edges[i + 1]! - edges[i]!}%` }}
              >
                {label}
              </span>
            ) : null,
          )}
        </div>
        <div className="relative h-[18px]">
          <div aria-hidden className="absolute inset-x-0 inset-y-0.5 flex gap-0.5">
            {ZONES.map(({ label, bar }, i) => (
              <div
                key={label}
                className={cn('border-b-2 first:rounded-l-sm last:rounded-r-sm', bar)}
                style={{ width: `${edges[i + 1]! - edges[i]!}%` }}
              />
            ))}
          </div>
          <Handle
            label="Moderate starts at"
            value={bands.moderate}
            min={1}
            max={bands.high - 1}
            disabled={disabled}
            onChange={(v) => setBand('moderate', v)}
          />
          <Handle
            label="High starts at"
            value={bands.high}
            min={bands.moderate + 1}
            max={bands.critical - 1}
            disabled={disabled}
            onChange={(v) => setBand('high', v)}
          />
          <Handle
            label="Critical starts at"
            value={bands.critical}
            min={bands.high + 1}
            max={100}
            disabled={disabled}
            onChange={(v) => setBand('critical', v)}
          />
        </div>
        <div aria-hidden className="nums relative h-5 text-xs text-ink-3">
          {edges.slice(1, -1).map((edge, i, all) => (
            <span
              key={i}
              className={cn(
                'absolute mt-1 -translate-x-1/2',
                // Limits a few points apart would print over each other, so they lean outwards.
                all[i + 1]! - edge < 5 && '-translate-x-full',
                edge - all[i - 1]! < 5 && 'translate-x-0',
              )}
              style={{ left: `${edge}%` }}
            >
              {edge}
            </span>
          ))}
        </div>

        <PullDots pulls={pulls} />

        <div className="relative mt-1 h-[18px]">
          <div
            aria-hidden
            className="absolute inset-x-0 top-1/2 h-1 -translate-y-1/2 rounded-full bg-surface-4"
          />
          <div
            aria-hidden
            className="absolute top-1/2 h-1 -translate-y-1/2 bg-warning/60"
            style={{ left: `${warn}%`, right: `${100 - (block ?? 100)}%` }}
          />
          {block !== null && (
            <div
              aria-hidden
              className="absolute right-0 top-1/2 h-1 -translate-y-1/2 rounded-r-full bg-danger"
              style={{ left: `${block}%` }}
            />
          )}
          <Handle
            label="Warn at a score of"
            value={warn}
            min={0}
            max={block ?? 100}
            disabled={disabled}
            // Both handles can share a value. Whichever has room to move has to be on top.
            raised={warn > 50}
            onChange={(v) => onChange({ warnAtScore: v })}
          />
          {block !== null && (
            <Handle
              label="Block at a score of"
              value={block}
              min={warn}
              max={100}
              disabled={disabled}
              onChange={(v) => onChange({ blockAtScore: v })}
            />
          )}
        </div>
        <div aria-hidden className="relative mt-1 h-5 text-xs font-medium">
          <span
            className="nums absolute -translate-x-1/2 whitespace-nowrap text-warning-fg"
            style={{ left: `clamp(1.5rem, ${warn}%, 100% - 1.5rem)` }}
          >
            Warn {warn}
          </span>
          {block !== null && block - warn >= 12 && (
            <span
              className="nums absolute -translate-x-1/2 whitespace-nowrap text-danger-fg"
              style={{ left: `clamp(1.5rem, ${block}%, 100% - 1.5rem)` }}
            >
              Block {block}
            </span>
          )}
        </div>
      </div>

      <Switch
        className="mt-5"
        checked={block !== null}
        disabled={disabled}
        onCheckedChange={(on) => onChange({ blockAtScore: on ? Math.max(75, warn) : null })}
        label="Block on the score alone"
        description={
          block === null
            ? 'Off: only a failed gate can block. A high score leads to a warning at most.'
            : `A score of ${block} or more is blocked even when every gate is open.`
        }
      />
    </div>
  );
}

interface HandleProps {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  raised?: boolean;
  onChange: (value: number) => void;
}

/** All handles share the 0 to 100 scale, so limits apply to the value and not to the input. */
function Handle({ label, value, min, max, disabled, raised, onChange }: HandleProps) {
  return (
    <input
      type="range"
      aria-label={label}
      className={cn('limit-range', raised && 'z-[1]')}
      min={0}
      max={100}
      value={value}
      disabled={disabled}
      onChange={(e) => onChange(Math.min(max, Math.max(min, Number(e.target.value))))}
    />
  );
}

const LABEL_WIDTH = 46;

/** Where the open pull requests fall. They move while the weights do, which is the point. */
function PullDots({ pulls }: { pulls: readonly PullPreview[] }) {
  const [ref, width] = useWidth<HTMLDivElement>();
  const taken: number[] = [];
  const placed = [...pulls]
    .sort((a, b) => a.after.score - b.after.score || a.pull.number - b.pull.number)
    .map((p) => {
      const x = (p.after.score / 100) * width;
      let lane = taken.findIndex((right) => right <= x);
      if (lane === -1) lane = taken.length;
      taken[lane] = x + LABEL_WIDTH;
      return { ...p, lane };
    });
  return (
    <div
      ref={ref}
      aria-hidden
      className="relative mt-2"
      style={{ height: `${Math.max(1, taken.length) * 1.25}rem` }}
    >
      {placed.map(({ pull, after, lane }) => (
        <span
          key={pull.pullRequestId}
          title={`#${pull.number} ${pull.title}: ${DECISION_LOOK[after.decision].label}, score ${after.score}`}
          className="nums absolute flex items-center gap-1 text-xs text-ink-3 transition-[left,top] duration-250 ease-out-soft"
          style={{ left: `calc(${after.score}% - 5px)`, top: `${lane * 1.25}rem` }}
        >
          <span className={cn('size-2.5 shrink-0 rounded-full', DOT[after.decision])} />
          {pull.number}
        </span>
      ))}
    </div>
  );
}
