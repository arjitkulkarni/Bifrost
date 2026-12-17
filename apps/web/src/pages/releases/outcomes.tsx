import type { ReleaseOutcome } from '@bifrost/shared';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  Siren,
  Undo2,
  type LucideIcon,
} from 'lucide-react';
import { Badge, type Tone } from '@/components/ui';

/** How a release went, in the order a filter lists it: what needs attention first. */
export const OUTCOMES = ['pending', 'healthy', 'degraded', 'incident', 'rolled_back'] as const;

/** The outcomes a person can record. `pending` only means that nobody has yet. */
export type RecordableOutcome = Exclude<ReleaseOutcome, 'pending'>;

export const OUTCOME_LOOK: Record<
  ReleaseOutcome,
  { label: string; tone: Tone; icon: LucideIcon; meaning: string }
> = {
  pending: {
    label: 'Waiting',
    tone: 'neutral',
    icon: CircleDashed,
    meaning: 'Nobody has recorded how it went.',
  },
  healthy: {
    label: 'Healthy',
    tone: 'success',
    icon: CircleCheck,
    meaning: 'It worked as intended. Nobody had to step in.',
  },
  degraded: {
    label: 'Degraded',
    tone: 'warning',
    icon: CircleAlert,
    meaning: 'It worked, but slower or worse than before for a while.',
  },
  incident: {
    label: 'Incident',
    tone: 'danger',
    icon: Siren,
    meaning: 'Users were affected and somebody had to respond.',
  },
  rolled_back: {
    label: 'Rolled back',
    tone: 'danger',
    icon: Undo2,
    meaning: 'The previous version was put back.',
  },
};

/** What risk calibration counts as a failure. The same rule as the analytics aggregate. */
export const isFailure = (outcome: ReleaseOutcome) =>
  outcome === 'incident' || outcome === 'rolled_back';

export function OutcomeBadge({ outcome }: { outcome: ReleaseOutcome }) {
  const { label, tone, icon: Icon } = OUTCOME_LOOK[outcome];
  return (
    <Badge tone={tone} dashed={outcome === 'pending'} icon={<Icon aria-hidden />}>
      <span className="sr-only">Outcome: </span>
      {label}
    </Badge>
  );
}
