import type { ReactNode } from 'react';
import { Glyph, type GlyphName } from '@/components/ui/Glyph';

/**
 * Status and decision marks for the landing page. The kit's badges would pull tailwind-merge into
 * the first download, so this keeps the same rule with less code: always an icon and a word, and
 * a result that does not exist is drawn dashed.
 */

export type Mark = 'passed' | 'failed' | 'warning' | 'unknown';

interface Look {
  icon: GlyphName;
  word: string;
  tone: string;
}

const MARKS: Record<Mark, Look> = {
  passed: { icon: 'check', word: 'Passed', tone: 'text-success-fg' },
  failed: { icon: 'close', word: 'Failed', tone: 'text-danger-fg' },
  warning: { icon: 'warning', word: 'Warning', tone: 'text-warning-fg' },
  unknown: { icon: 'dashed', word: 'Not run', tone: 'text-ink-muted' },
};

/** Only the icon, for lines that say the result in their own words. */
export function MarkIcon({
  mark,
  word = MARKS[mark].word,
  className = '',
}: {
  mark: Mark;
  /** What is read aloud, where the mark stands for something other than a check. */
  word?: string;
  className?: string;
}) {
  const { icon, tone } = MARKS[mark];
  return (
    <span className={`shrink-0 ${tone} ${className}`}>
      <Glyph name={icon} className="size-3.5" weight={2.5} />
      <span className="sr-only">{word}: </span>
    </span>
  );
}

export function StatusMark({ mark, children }: { mark: Mark; children?: ReactNode }) {
  const { icon, word, tone } = MARKS[mark];
  return (
    <span className={`inline-flex items-center gap-1 font-medium whitespace-nowrap ${tone}`}>
      <Glyph name={icon} className="size-3.5" weight={2.5} />
      {children ?? word}
    </span>
  );
}

export type DecisionKey = 'READY' | 'READY_WITH_WARNINGS' | 'BLOCKED' | 'INCOMPLETE';

const DECISIONS: Record<DecisionKey, Look> = {
  READY: {
    icon: 'check',
    word: 'Ready',
    tone: 'border-transparent bg-success-tint text-success-fg',
  },
  READY_WITH_WARNINGS: {
    icon: 'warning',
    word: 'Ready with warnings',
    tone: 'border-transparent bg-warning-tint text-warning-fg',
  },
  BLOCKED: {
    icon: 'stop',
    word: 'Blocked',
    tone: 'border-transparent bg-danger-tint text-danger-fg',
  },
  INCOMPLETE: {
    icon: 'dashed',
    word: 'Incomplete',
    tone: 'border-dashed border-ink-muted/60 text-ink-3',
  },
};

export function DecisionMark({
  decision,
  size = 'md',
}: {
  decision: DecisionKey;
  size?: 'md' | 'lg';
}) {
  const { icon, word, tone } = DECISIONS[decision];
  return (
    <span
      className={`inline-flex items-center rounded-md border font-semibold whitespace-nowrap ${tone} ${
        size === 'lg' ? 'gap-2 px-3 py-1.5 text-base' : 'gap-1.5 px-2 py-0.5 text-sm'
      }`}
    >
      <Glyph name={icon} className={size === 'lg' ? 'size-[1.125rem]' : 'size-3.5'} weight={2.25} />
      {word}
    </span>
  );
}
