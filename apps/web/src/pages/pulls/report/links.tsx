import { createContext, Fragment, useContext, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router';
import type { EvidenceRecordDTO } from '@bifrost/shared';
import { STATUS_LOOK } from '@/components/ui';
import { cn } from '@/lib/cn';
import { formatDateTime, formatRelativeTime } from '@/lib/format';

/**
 * Links inside a report. A citation is a real link with its own URL, so it can be copied, opened
 * in a new tab and undone with Back. `jump` in the navigation state tells the target tab to scroll
 * to the item and focus it, which a plain reload of the same URL should not do.
 */

export interface JumpState {
  jump?: string;
}

export const toEvidence = (evidenceId: string) => ({
  search: `?tab=evidence&evidence=${evidenceId}`,
});
export const toNode = (nodeId: string) => ({
  search: `?tab=impact&node=${encodeURIComponent(nodeId)}`,
});
export const toTab = (tab: string) => ({ search: tab === 'impact' ? '' : `?tab=${tab}` });

/**
 * The path of the report the links belong to, for pages that quote a report without being one.
 * Inside a report it stays unset: there a link only changes the search part.
 */
export const ReportPath = createContext<string | undefined>(undefined);

export const reportPath = (pullRequestId: string) => `/app/pull-requests/${pullRequestId}`;

/** What the last in-report link asked to see, and a key that changes with every click. */
export function useJump(): { target: string | null; key: string } {
  const { state, key } = useLocation();
  return { target: (state as JumpState | null)?.jump ?? null, key };
}

export interface JumpLinkProps {
  to: { search: string };
  /** Item to focus: an evidence id, a node id or a tab name. */
  jump: string;
  className?: string;
  children: ReactNode;
  'aria-label'?: string;
}

export function JumpLink({ to, jump, className, children, ...props }: JumpLinkProps) {
  const pathname = useContext(ReportPath);
  return (
    <Link
      to={pathname ? { ...to, pathname } : to}
      state={{ jump } satisfies JumpState}
      preventScrollReset={!pathname}
      className={cn(
        'font-medium text-accent-fg underline-offset-4 hover:underline [&_svg]:size-3.5',
        className,
      )}
      {...props}
    >
      {children}
    </Link>
  );
}

const TONE_TEXT: Record<string, string> = {
  success: 'text-success-fg',
  danger: 'text-danger-fg',
  warning: 'text-warning-fg',
  neutral: 'text-ink-muted',
};

/** The icon of a status in its colour. Always pair it with the status word. */
export function StatusIcon({
  status,
  className,
}: {
  status: EvidenceRecordDTO['status'];
  className?: string;
}) {
  const { icon: Icon, tone } = STATUS_LOOK[status];
  return <Icon aria-hidden className={cn('size-4 shrink-0', TONE_TEXT[tone], className)} />;
}

/** A citation: the evidence id with its current status, linking to the record. */
export function EvidenceRef({
  id,
  evidence,
}: {
  id: string;
  evidence: readonly EvidenceRecordDTO[];
}) {
  const record = evidence.find((e) => e.evidenceId === id);
  // An id that does not exist must not look like proof.
  if (!record) return <span className="font-mono text-[0.8125em]">{id}</span>;
  return (
    <JumpLink
      to={toEvidence(id)}
      jump={id}
      aria-label={`Evidence ${id}, ${STATUS_LOOK[record.status].label.toLowerCase()}: ${record.title}`}
      className="inline-flex items-center gap-1 rounded bg-accent-tint px-1.5 align-baseline font-mono text-[0.8125em] leading-5 font-normal whitespace-nowrap hover:bg-surface-4"
    >
      <StatusIcon status={record.status} className="size-3!" />
      {id}
    </JumpLink>
  );
}

/**
 * The rules name the key of a check next to its id, as in "E-001 failed (API contract:
 * contract:GET /users:acme/web/src/api.ts)". The citation already leads there, so the key goes.
 */
const withoutKeys = (text: string, evidence: readonly EvidenceRecordDTO[]) =>
  evidence.reduce((rest, { key }) => rest.replaceAll(`: ${key})`, ')'), text);

/** Text written by the rules, with every evidence id in it turned into a citation. */
export function Cited({
  children,
  evidence,
}: {
  children: string;
  evidence: readonly EvidenceRecordDTO[];
}) {
  return (
    <>
      {withoutKeys(children, evidence)
        .split(/(E-\d{3,}|`[^`]+`)/)
        .map((part, i) => {
          if (/^E-\d{3,}$/.test(part)) return <EvidenceRef key={i} id={part} evidence={evidence} />;
          if (part.startsWith('`'))
            return (
              <code key={i} className="text-[0.9em] break-words text-ink">
                {part.slice(1, -1)}
              </code>
            );
          return <Fragment key={i}>{part}</Fragment>;
        })}
    </>
  );
}

/** Relative time that gives the exact moment on hover and to assistive technology. */
export function When({ at, className }: { at: string | null; className?: string }) {
  if (!at) return null;
  return (
    <time dateTime={at} title={formatDateTime(at)} className={className}>
      {formatRelativeTime(at)}
    </time>
  );
}
