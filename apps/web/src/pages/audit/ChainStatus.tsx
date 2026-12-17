import {
  CircleAlert,
  CircleCheck,
  CircleX,
  Link2,
  PencilLine,
  ScanLine,
  type LucideIcon,
} from 'lucide-react';
import { cn } from '@/lib/cn';
import { verdictOf, type ChainFacts, type Verdict } from './verdict';

const LOOK: Record<Verdict['kind'], { icon: LucideIcon; tone: string }> = {
  idle: { icon: Link2, tone: 'text-ink-muted' },
  working: { icon: ScanLine, tone: 'text-accent-fg' },
  holds: { icon: CircleCheck, tone: 'text-success-fg' },
  breaks: { icon: CircleX, tone: 'text-danger-fg' },
  failed: { icon: CircleAlert, tone: 'text-warning-fg' },
  altered: { icon: PencilLine, tone: 'text-ink-muted' },
};

/** What the chain says right now, and what to do about it. */
export function ChainStatus(facts: ChainFacts) {
  const { kind, title, text } = verdictOf(facts);
  const { icon: Icon, tone } = LOOK[kind];
  return (
    <div data-verdict={kind} className="flex min-h-[5.5rem] min-w-0 gap-3 sm:min-h-[4.5rem]">
      <Icon aria-hidden className={cn('mt-0.5 size-5 shrink-0', tone)} />
      {/* During the replay the number changes every frame, which must not be read out. */}
      <div role="status" aria-live={facts.replay ? 'off' : 'polite'} className="min-w-0">
        <h2 className="nums text-base leading-6 font-semibold">{title}</h2>
        <p className="max-w-[62ch] text-sm text-ink-4">{text}</p>
      </div>
    </div>
  );
}
