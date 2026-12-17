import type { ReactNode } from 'react';
import { Field, Input } from '@/components/ui';
import { cn } from '@/lib/cn';
import { Section } from '../Section';

export const MIN_DAYS = 7;
export const MAX_DAYS = 3650;
const PRESETS = [30, 90, 180, 365];

export interface RetentionProps {
  /** As typed. */
  days: string;
  onDaysChange: (days: string) => void;
  mistake: ReactNode;
}

export function Retention({ days, onDaysChange, mistake }: RetentionProps) {
  return (
    <Section
      title="How long to keep data"
      description="Counted from the day a pull request was closed. After that its analyses, evidence and explanations are deleted. The final decision, approvals, releases and the audit log stay, and an open pull request loses nothing."
    >
      <div className="max-w-md">
        <Field label="Keep evidence and analyses for" error={mistake}>
          <Input
            value={days}
            onChange={(e) => onDaysChange(e.target.value.trim())}
            inputMode="numeric"
            autoComplete="off"
            className="nums w-full"
            trailing={<span className="pr-2 text-sm text-ink-muted">days</span>}
          />
        </Field>
        <div className="mt-2.5 flex flex-wrap gap-2">
          {PRESETS.map((preset) => {
            const chosen = Number(days) === preset;
            return (
              <button
                key={preset}
                type="button"
                aria-pressed={chosen}
                onClick={() => onDaysChange(String(preset))}
                className={cn(
                  'nums h-8 rounded-md border px-2.5 text-[0.8125rem] font-medium transition-colors duration-150 disabled:opacity-50',
                  chosen
                    ? 'border-accent bg-accent-tint text-accent-fg'
                    : 'border-(--ui-control-line) bg-surface text-ink-3 hover:border-(--ui-control-line-hover) hover:text-ink',
                )}
              >
                {preset === 365 ? '1 year' : `${preset} days`}
              </button>
            );
          })}
        </div>
      </div>
    </Section>
  );
}
