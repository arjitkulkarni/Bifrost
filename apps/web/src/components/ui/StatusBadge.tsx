import type { Decision, EvidenceStatus, RiskBand } from '@bifrost/shared';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleSlash,
  CircleX,
  OctagonX,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { Badge, type Tone } from './Badge';

/**
 * The three verdict badges. Each shows an icon and a word, so status never depends on colour.
 * Results that do not exist (not run, unknown, incomplete) are drawn dashed and unfilled: they
 * must never be mistaken for a quiet kind of pass.
 */

interface Look {
  label: string;
  tone: Tone;
  icon: LucideIcon;
  dashed?: boolean;
}

export const STATUS_LOOK: Record<EvidenceStatus, Look> = {
  passed: { label: 'Passed', tone: 'success', icon: CircleCheck },
  failed: { label: 'Failed', tone: 'danger', icon: CircleX },
  warning: { label: 'Warning', tone: 'warning', icon: CircleAlert },
  not_run: { label: 'Not run', tone: 'neutral', icon: CircleDashed, dashed: true },
  unknown: { label: 'Unknown', tone: 'neutral', icon: CircleHelp, dashed: true },
  skipped: { label: 'Skipped', tone: 'neutral', icon: CircleSlash },
};

export const DECISION_LOOK: Record<Decision, Look> = {
  READY: { label: 'Ready', tone: 'success', icon: CircleCheck },
  READY_WITH_WARNINGS: { label: 'Ready with warnings', tone: 'warning', icon: CircleAlert },
  BLOCKED: { label: 'Blocked', tone: 'danger', icon: OctagonX },
  INCOMPLETE: { label: 'Incomplete', tone: 'neutral', icon: CircleDashed, dashed: true },
};

const BAND_LOOK: Record<RiskBand, { label: string; tone: Tone; level: number }> = {
  low: { label: 'Low', tone: 'success', level: 1 },
  moderate: { label: 'Moderate', tone: 'warning', level: 2 },
  high: { label: 'High', tone: 'orange', level: 3 },
  critical: { label: 'Critical', tone: 'danger', level: 4 },
};

export function StatusBadge({ status, className }: { status: EvidenceStatus; className?: string }) {
  const { label, tone, icon: Icon, dashed } = STATUS_LOOK[status];
  return (
    <Badge tone={tone} dashed={dashed} icon={<Icon aria-hidden />} className={className}>
      {label}
    </Badge>
  );
}

export interface DecisionBadgeProps {
  /** Null while no decision has been made. */
  decision: Decision | null;
  /** `lg` is for the one place on a page that announces the decision. */
  size?: 'md' | 'lg';
  className?: string;
}

export function DecisionBadge({ decision, size = 'md', className }: DecisionBadgeProps) {
  const look: Look = decision
    ? DECISION_LOOK[decision]
    : { label: 'No decision yet', tone: 'neutral', icon: CircleDashed, dashed: true };
  const Icon = look.icon;
  return (
    <Badge
      tone={look.tone}
      dashed={look.dashed}
      icon={<Icon aria-hidden />}
      className={cn(
        size === 'lg' && 'h-9 gap-2 rounded-md px-3 text-sm font-semibold [&_svg]:size-[1.125rem]',
        className,
      )}
    >
      {look.label}
    </Badge>
  );
}

export function RiskBandBadge({ band, className }: { band: RiskBand; className?: string }) {
  const { label, tone, level } = BAND_LOOK[band];
  return (
    <Badge tone={tone} icon={<BandMeter level={level} />} className={className}>
      <span className="sr-only">Risk: </span>
      {label}
    </Badge>
  );
}

/** Four rising bars, filled up to the band. */
function BandMeter({ level }: { level: number }) {
  return (
    <svg viewBox="0 0 14 14" fill="currentColor" aria-hidden>
      {[1, 2, 3, 4].map((step) => (
        <rect
          key={step}
          x={step * 3 - 1.5}
          y={12 - step * 2.5}
          width="2"
          height={step * 2.5}
          rx="0.5"
          opacity={step <= level ? 1 : 0.25}
        />
      ))}
    </svg>
  );
}
