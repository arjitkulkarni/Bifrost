import { useState, type CSSProperties } from 'react';
import { CircleDashed } from 'lucide-react';
import { STATUS_LOOK } from '@/components/ui';
import { cn } from '@/lib/cn';
import type { PullRequestReport } from '@/data/types';
import { StatusIcon, toEvidence, toTab, JumpLink } from './links';
import { checksOf, isMissing, type CheckSlot } from './verdict';
import { CATEGORY_LABEL } from './crossing';

const GRID =
  'grid grid-cols-2 gap-2 min-[520px]:grid-cols-3 lg:grid-cols-[repeat(auto-fit,minmax(8.25rem,1fr))]';
const BLANKS = [0, 1, 2, 3];

/** Every check of the pull request at a glance. During a run each plate turns when it reports. */
export function EvidenceStrip({ report }: { report: PullRequestReport }) {
  const checks = checksOf(report);
  if (checks.length === 0)
    return report.progress ? (
      <>
        <div aria-hidden className={GRID}>
          {BLANKS.map((i) => (
            <div
              key={i}
              className="hatch h-[4.75rem] rounded-md motion-safe:animate-pulse border border-dashed border-line-strong"
              style={{ animationDelay: `${i * 150}ms` }}
            />
          ))}
        </div>
        <p className="sr-only">The checks are chosen once the change has been read.</p>
      </>
    ) : (
      <p className="text-sm text-ink-muted">No check has looked at this commit.</p>
    );
  return (
    <ul aria-label="Checks" className={GRID}>
      {checks.map((check, i) => (
        <li key={check.key}>
          <CheckPlate
            check={check}
            byHand={
              check.record !== null &&
              report.overriddenEvidenceIds.includes(check.record.evidenceId)
            }
            index={i}
            // Two checks of one kind need more than the kind to be told apart.
            numbered={checks.some((o) => o !== check && o.category === check.category)}
          />
        </li>
      ))}
    </ul>
  );
}

function CheckPlate({
  check,
  byHand,
  index,
  numbered,
}: {
  check: CheckSlot;
  /** Somebody typed this result in. The plate has to say so, or it would pass for a check. */
  byHand: boolean;
  index: number;
  numbered: boolean;
}) {
  // The front keeps the previous result while it turns away, so the turn itself stays readable.
  const { record, name, category, required } = check;
  const [settled, setSettled] = useState(record);
  if (record && settled !== record) setSettled(record);
  const waiting = record === null;
  const label = settled ? STATUS_LOOK[settled.status].label : '';
  const heading = (
    <span className="truncate text-[0.8125rem] leading-5 font-medium text-ink">
      {CATEGORY_LABEL[category]}
      {numbered && settled && (
        <span className="ml-1.5 font-mono text-xs font-normal text-ink-muted">
          {settled.evidenceId}
        </span>
      )}
    </span>
  );

  return (
    <JumpLink
      to={record ? toEvidence(record.evidenceId) : toTab('evidence')}
      jump={record ? record.evidenceId : 'evidence'}
      aria-label={`${name}: ${waiting ? 'waiting for a result' : label.toLowerCase()}${byHand ? ', set by hand' : ''}${required ? '' : ', optional'}`}
      className="group block h-[4.75rem] rounded-md text-ink no-underline hover:no-underline"
    >
      <div
        data-waiting={waiting}
        className="plate h-full"
        // Turning away runs along the row; turning back follows the checks themselves.
        style={{ '--delay': waiting ? `${index * 45}ms` : '0ms' } as CSSProperties}
      >
        <div className="plate-turn">
          <div
            className={cn(
              'plate-face flex flex-col justify-between rounded-md border px-3 py-2.5 transition-colors duration-150',
              !settled || isMissing(settled.status)
                ? 'hatch border-dashed border-(--ui-control-line) bg-surface'
                : settled.status === 'failed'
                  ? 'border-transparent bg-danger-tint group-hover:border-danger-fg'
                  : settled.status === 'warning'
                    ? 'border-transparent bg-warning-tint group-hover:border-warning-fg'
                    : 'border-line bg-surface-2 group-hover:border-(--ui-control-line-hover)',
            )}
          >
            {heading}
            <span className="flex items-center gap-1.5 text-[0.8125rem] leading-5 text-ink-4">
              {settled && <StatusIcon status={settled.status} />}
              {label}
              {byHand ? (
                <span className="ml-auto text-xs font-medium text-warning-fg">By hand</span>
              ) : (
                !required && <span className="ml-auto text-xs text-ink-muted">Optional</span>
              )}
            </span>
          </div>
          <div className="plate-face plate-back hatch flex flex-col justify-between rounded-md border border-dashed border-(--ui-control-line) bg-surface px-3 py-2.5">
            {heading}
            <span className="flex items-center gap-1.5 text-[0.8125rem] leading-5 text-ink-muted">
              <CircleDashed aria-hidden className="size-4 motion-safe:animate-pulse-dot" />
              Waiting
            </span>
          </div>
        </div>
      </div>
    </JumpLink>
  );
}
