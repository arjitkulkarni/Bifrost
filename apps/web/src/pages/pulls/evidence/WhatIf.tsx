import { toast } from 'sonner';
import type { EvidenceRecordDTO, EvidenceStatus } from '@bifrost/shared';
import { Button, DecisionBadge, Select, STATUS_LOOK } from '@/components/ui';
import { hasRole } from '@/data/actor';
import { useActingUser, useAuditLog, useSetEvidenceOutcome } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { errorMessage } from '@/lib/api';

const STATUSES = Object.keys(STATUS_LOOK) as EvidenceStatus[];

/**
 * Sets a result by hand to see what it does to the decision. The report only carries the result
 * in effect, so the reported one is looked up in the audit log, which records every override.
 */
export function WhatIf({
  record,
  report,
}: {
  record: EvidenceRecordDTO;
  report: PullRequestReport;
}) {
  const { id } = report.pullRequest;
  const actor = useActingUser();
  const setOutcome = useSetEvidenceOutcome(id);
  const overridden = report.overriddenEvidenceIds.includes(record.evidenceId);
  const log = useAuditLog({ action: 'evidence.overridden', targetId: id, pageSize: 50 });
  const entry = log.data?.items.find((a) => a.metadata.evidenceId === record.evidenceId);
  const reported = overridden ? (entry?.metadata.reported as EvidenceStatus | undefined) : null;

  if (!hasRole(actor, 'reviewer')) return null;
  const change = (status: EvidenceStatus) =>
    setOutcome.mutate(
      { evidenceId: record.evidenceId, status },
      {
        onError: (error) =>
          toast.error('The result was not changed', { description: errorMessage(error) }),
      },
    );

  return (
    <div className="rounded-md border border-dashed border-(--ui-control-line) p-4">
      <h4 className="text-sm font-semibold">
        {overridden ? 'This result was set by hand' : 'What if it had reported something else?'}
      </h4>
      <p className="mt-1 max-w-[62ch] text-sm text-ink-4">
        {overridden
          ? `${reported ? `The check itself reported: ${STATUS_LOOK[reported].label.toLowerCase()}. ` : ''}Running the checks again brings the reported result back.`
          : 'Change it and watch the decision follow. The audit log records the change under your name.'}
      </p>
      <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-3">
        <Select
          aria-label={`Result of ${record.checkName}`}
          size="sm"
          className="w-40"
          value={record.status}
          disabled={setOutcome.isPending || report.progress !== null}
          onValueChange={change}
          options={STATUSES.map((value) => ({ value, label: STATUS_LOOK[value].label }))}
        />
        <p role="status" className="flex items-center gap-2 text-sm text-ink-muted">
          Decision
          <DecisionBadge decision={report.progress ? null : (report.risk?.decision ?? null)} />
        </p>
        {reported && (
          <Button size="sm" loading={setOutcome.isPending} onClick={() => change(reported)}>
            Restore reported result
          </Button>
        )}
      </div>
    </div>
  );
}
