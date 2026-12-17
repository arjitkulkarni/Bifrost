import { useState, type CSSProperties } from 'react';
import { CircleDashed } from 'lucide-react';
import type { Decision } from '@bifrost/shared';
import { DECISION_LOOK } from '@/components/ui';
import { cn } from '@/lib/cn';

interface Look {
  tone: string;
  tint: string;
  text: string;
}

const COLOURS: Record<Decision, Look> = {
  READY: { tone: '--bf-success-strong', tint: '--bf-success-tint', text: 'text-success-fg' },
  READY_WITH_WARNINGS: { tone: '--bf-warning', tint: '--bf-warning-tint', text: 'text-warning-fg' },
  BLOCKED: { tone: '--bf-danger', tint: '--bf-danger-tint', text: 'text-danger-fg' },
  INCOMPLETE: { tone: '--bf-ink-muted', tint: '--bf-bg-2', text: 'text-ink-3' },
};

const UNDECIDED: Look = { tone: '--bf-ink-muted', tint: '--bf-bg-2', text: 'text-ink-muted' };

export interface DecisionPlateProps {
  /** Null when there is no decision for the commit. */
  decision: Decision | null;
  /** While checks are still reporting the plate shows its back: there is no decision to read. */
  deciding: boolean;
  /** What the decision means for the merge, in a few words. */
  note?: string | null;
  /** On the back: what is going on, and how far it is. */
  stage?: string;
  progress?: string;
  size?: 'md' | 'sm';
}

/** The decision as a physical plate. It turns face down when a run starts and back when it ends. */
export function DecisionPlate({
  decision,
  deciding,
  note = null,
  stage = 'Checking',
  progress,
  size = 'md',
}: DecisionPlateProps) {
  // While the plate turns away, its front keeps saying what it said.
  const [front, setFront] = useState({ decision, note });
  if (!deciding && (front.decision !== decision || front.note !== note))
    setFront({ decision, note });
  const { decision: shown } = front;
  const { label, icon: Icon } = shown
    ? DECISION_LOOK[shown]
    : { label: 'No decision', icon: CircleDashed };
  const { tone, tint, text } = shown ? COLOURS[shown] : UNDECIDED;
  const face = 'decision-plate plate-face flex items-center rounded-lg font-semibold';
  const layout =
    size === 'md'
      ? 'justify-start gap-3 px-5 text-xl leading-6 sm:flex-col sm:justify-center sm:gap-2 sm:px-3 sm:text-center'
      : 'justify-start gap-2.5 px-4 text-base leading-5';
  return (
    <div
      data-waiting={deciding}
      className={cn('plate', size === 'md' ? 'h-[4.5rem] sm:h-40 sm:w-44' : 'h-12 w-fit min-w-40')}
      style={{ '--plate-tone': `var(${tone})`, '--plate-tint': `var(${tint})` } as CSSProperties}
    >
      <div className="plate-turn">
        <div aria-hidden={deciding} className={cn(face, layout, text)}>
          <Icon aria-hidden className={size === 'md' ? 'size-8 sm:size-10' : 'size-5'} />
          <span>
            {label}
            {front.note && (
              <span className="mt-0.5 block text-sm leading-5 font-medium text-ink-3 sm:mt-1">
                {front.note}
              </span>
            )}
          </span>
        </div>
        <div
          aria-hidden={!deciding}
          className={cn(face, 'plate-back text-ink-3', layout)}
          style={
            {
              '--plate-tone': 'var(--bf-ink-muted)',
              '--plate-tint': 'transparent',
            } as CSSProperties
          }
        >
          <span className="text-base">{stage}</span>
          {progress && <span className="nums text-sm font-normal text-ink-muted">{progress}</span>}
        </div>
      </div>
    </div>
  );
}
