import type { ReleaseOutcome } from '@bifrost/shared';

/** One release. Shape and fill differ as well as colour: failures are solid, the rest is open. */
export function OutcomeMark({
  outcome,
  x,
  y,
  r,
}: {
  outcome: ReleaseOutcome;
  x: number;
  y: number;
  r: number;
}) {
  if (outcome === 'incident') return <circle cx={x} cy={y} r={r} className="fill-danger" />;
  if (outcome === 'rolled_back')
    return (
      <rect
        x={x - r * 0.9}
        y={y - r * 0.9}
        width={r * 1.8}
        height={r * 1.8}
        rx={1}
        className="fill-danger"
      />
    );
  if (outcome === 'degraded')
    return (
      <path
        d={`M${x} ${y - r - 0.5}l${r + 0.5} ${r + 0.5}l${-r - 0.5} ${r + 0.5}l${-r - 0.5} ${-r - 0.5}Z`}
        className="fill-warning"
      />
    );
  return (
    <circle
      cx={x}
      cy={y}
      r={r - 0.75}
      strokeWidth={1.5}
      strokeDasharray={outcome === 'pending' ? '2 2' : undefined}
      className={
        outcome === 'pending'
          ? 'fill-none stroke-ink-muted'
          : 'fill-success-tint stroke-success-strong'
      }
    />
  );
}
