import { useRef, useState, type CSSProperties, type PointerEvent } from 'react';
import { CircleCheck, CircleX, GitPullRequest, OctagonX, type LucideIcon } from 'lucide-react';
import { DecisionBadge, Switch } from '@/components/ui';
import { cn } from '@/lib/cn';
import './gate.css';

/**
 * The product's central rule as an object you can operate: three checks and the decision resting
 * on them. Keeping the old response field makes the contract check pass, and only then does the
 * decision change. The stack itself is decorative for assistive technology; the text and the
 * decision badge below it say the same thing.
 */

type Tone = 'passed' | 'failed' | 'plain';

const TINT: Record<Tone, string> = {
  passed: 'var(--bf-success-tint)',
  failed: 'var(--bf-danger-tint)',
  plain: 'transparent',
};
const ICON_TONE: Record<Tone, string> = {
  passed: 'text-success-fg',
  failed: 'text-danger-fg',
  plain: 'text-ink-muted',
};

interface Plate {
  id: string;
  label: string;
  tone: Tone;
  icon: LucideIcon;
}

/** The decision rests on top of everything else. */
const DECISION_LEVEL = 4;

const platesFor = (fixed: boolean): Plate[] => [
  { id: 'change', label: 'customer-api #184', tone: 'plain', icon: GitPullRequest },
  { id: 'types', label: 'Typecheck passed', tone: 'passed', icon: CircleCheck },
  { id: 'tests', label: 'Unit tests passed', tone: 'passed', icon: CircleCheck },
  fixed
    ? { id: 'contract-ok', label: 'Contract holds', tone: 'passed', icon: CircleCheck }
    : { id: 'contract-broken', label: 'Contract broken', tone: 'failed', icon: CircleX },
  fixed
    ? { id: 'ready', label: 'Ready', tone: 'passed', icon: CircleCheck }
    : { id: 'blocked', label: 'Blocked', tone: 'failed', icon: OctagonX },
];

export function GateStack() {
  const [fixed, setFixed] = useState(false);
  const [touched, setTouched] = useState(false);
  const stackRef = useRef<HTMLDivElement>(null);

  // Written straight to CSS variables: following the pointer should not re-render anything.
  const tilt = (e: PointerEvent<HTMLElement>) => {
    const box = e.currentTarget.getBoundingClientRect();
    const style = stackRef.current?.style;
    style?.setProperty('--tilt-x', String(((e.clientX - box.left) / box.width) * 2 - 1));
    style?.setProperty('--tilt-y', String(((e.clientY - box.top) / box.height) * 2 - 1));
  };
  const rest = () => {
    stackRef.current?.style.setProperty('--tilt-x', '0');
    stackRef.current?.style.setProperty('--tilt-y', '0');
  };

  return (
    <div
      onPointerMove={tilt}
      onPointerLeave={rest}
      className="sticky top-0 flex h-dvh min-h-[46rem] flex-col items-center justify-center overflow-hidden px-10"
    >
      <div
        aria-hidden
        className="gate-scene grid h-[27rem] w-full place-items-center pt-44 select-none"
      >
        <div ref={stackRef} className="gate-stack">
          <div className="gate-ground" />
          {platesFor(fixed).map((plate, level) => (
            <div
              key={plate.id}
              className={cn('gate-plate', level === DECISION_LEVEL && 'gate-decision')}
              style={{ '--level': level } as CSSProperties}
            >
              <div
                className="gate-face text-ink"
                style={
                  {
                    '--tint': TINT[plate.tone],
                    // After the first build-up only the two changed plates re-arrive.
                    '--delay': `${touched ? (level === DECISION_LEVEL ? 220 : 0) : 120 + level * 130}ms`,
                  } as CSSProperties
                }
              >
                <plate.icon
                  className={cn(
                    level === DECISION_LEVEL ? 'size-8' : 'size-5',
                    'shrink-0',
                    ICON_TONE[plate.tone],
                  )}
                />
                {plate.label}
              </div>
            </div>
          ))}
        </div>
      </div>

      <div className="w-full max-w-md">
        <div className="flex items-center justify-between gap-4">
          <h2 className="text-base font-semibold">Rename name to fullName in user responses</h2>
          <DecisionBadge decision={fixed ? 'READY' : 'BLOCKED'} />
        </div>
        <p aria-live="polite" className="mt-2 min-h-[4.5rem] text-[0.9375rem] text-ink-4">
          {fixed ? (
            <>
              The response now carries both fields, so{' '}
              <code className="text-[0.875em]">customer-web</code> keeps working. Every required
              check has passed and the change is ready to approve.
            </>
          ) : (
            <>
              The API&apos;s own checks pass, but{' '}
              <code className="text-[0.875em]">customer-web</code> still reads{' '}
              <code className="text-[0.875em]">user.name</code>. One failed gate blocks the change,
              whatever else has passed.
            </>
          )}
        </p>
        <Switch
          className="mt-4 border-t border-line pt-4"
          checked={fixed}
          onCheckedChange={(next) => {
            setTouched(true);
            setFixed(next);
          }}
          label="Keep the old name field in the response"
          description="Sample pull request. Switch this on to see the decision change."
        />
      </div>
    </div>
  );
}
