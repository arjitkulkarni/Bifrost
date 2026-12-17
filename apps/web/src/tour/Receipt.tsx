import { useEffect, useState } from 'react';
import { CircleCheck, CircleX, RotateCcw } from 'lucide-react';
import { Link, useNavigate } from 'react-router';
import { toast } from 'sonner';
import type { AuditVerifyDTO } from '@bifrost/shared';
import { Button, CopyButton, Dialog, Spinner } from '@/components/ui';
import { verifyChain } from '@/data/audit';
import { workspace } from '@/data/workspace';
import { formatDuration, pluralize } from '@/lib/format';
import { forgetBefore, sampleBefore } from './sample';
import { endTour, TOUR_IDS, type TourSession } from './session';
import { TOURS } from './steps';

const OTHER: Record<TourSession['tour'], string> = {
  autopilot: 'Watch the autopilot',
  author: 'Take the author tour',
  lead: 'Take the release tour',
};

/** The end of a tour: what really happened in the workspace, and not what the texts have said. */
export default function Receipt({ session }: { session: TourSession }) {
  const navigate = useNavigate();
  const [log, setLog] = useState<{ check: AuditVerifyDTO; total: number } | null>(null);
  const facts = session.proofs.filter((p) => p.text !== undefined);
  const took = formatDuration((session.finishedAt ?? 0) - session.startedAt);

  useEffect(() => {
    let left = false;
    void workspace.getState().then(async ({ organization, audit }) => {
      const check = await verifyChain(organization.id, audit);
      if (!left) setLog({ check, total: audit.length });
    });
    return () => {
      left = true;
    };
  }, []);

  const written = log ? log.total - session.base : 0;
  const close = () => {
    forgetBefore();
    endTour();
  };
  const restore = () => {
    const putBack = sampleBefore();
    close();
    void putBack().then(() => toast.success('The sample is as it was before the tour'));
  };
  const text = [
    `Bifröst, ${TOURS[session.tour].name.toLowerCase()}, ${took}`,
    ...facts.map((f, i) => `${i + 1}. ${f.text}${f.entry ? ` (audit entry ${f.entry})` : ''}`),
    log?.check.valid ? `The audit log holds: ${log.check.checked} entries checked.` : '',
  ]
    .filter(Boolean)
    .join('\n');

  return (
    <Dialog
      open
      onOpenChange={(open) => !open && close()}
      size="lg"
      onOpenAutoFocus={(e) => {
        // Not on the first link: this is something to read.
        e.preventDefault();
        (e.currentTarget as HTMLElement).focus();
      }}
      title="What just happened"
      description={`${pluralize(facts.length, 'result')} in ${took}. Each one was read from the workspace after the step, so this list is a check and not a script.`}
      footer={
        <>
          <Button icon={<RotateCcw aria-hidden />} onClick={restore} className="sm:mr-auto">
            Put the sample back
          </Button>
          <CopyButton value={text} what="receipt" size="md">
            Copy
          </CopyButton>
          <Button variant="primary" onClick={close}>
            Look around on my own
          </Button>
        </>
      }
    >
      <ol className="divide-y divide-line border-y border-line">
        {facts.map((fact) => (
          <li key={fact.step} className="flex items-start gap-3 py-2.5 text-sm">
            <CircleCheck aria-hidden className="mt-0.5 size-4 shrink-0 text-success-fg" />
            <span className="min-w-0 flex-1 text-ink-2">{fact.text}</span>
            {fact.entry !== undefined && (
              <Link
                to={`/app/audit?entry=${fact.entry}`}
                onClick={close}
                className="nums shrink-0 text-accent-fg underline-offset-4 hover:underline"
              >
                Entry {fact.entry}
              </Link>
            )}
          </li>
        ))}
      </ol>

      <div
        role="status"
        className="mt-4 flex items-start gap-3 rounded-lg bg-surface-2 p-4 text-sm"
      >
        {!log ? (
          <>
            <Spinner className="mt-0.5" />
            <span>Calculating every fingerprint of the audit log again</span>
          </>
        ) : log.check.valid ? (
          <>
            <CircleCheck aria-hidden className="mt-0.5 size-5 shrink-0 text-success-fg" />
            <span>
              <span className="font-medium text-ink">
                The audit log holds. All {log.check.checked} entries were checked just now.
              </span>{' '}
              The tour wrote {pluralize(written, 'of them', 'of them')}.
            </span>
          </>
        ) : (
          <>
            <CircleX aria-hidden className="mt-0.5 size-5 shrink-0 text-danger-fg" />
            <span className="font-medium text-ink">
              The audit log breaks at entry {log.check.firstBrokenSeq}.
            </span>
          </>
        )}
      </div>

      <h3 className="mt-6 text-sm font-semibold">Go on with</h3>
      <div className="mt-2 flex flex-wrap gap-2">
        {TOUR_IDS.filter((id) => id !== session.tour).map((id) => (
          <Button key={id} size="sm" onClick={() => void navigate(`/tryme/${id}`)}>
            {OTHER[id]}
          </Button>
        ))}
        <Button
          size="sm"
          onClick={() => {
            close();
            void navigate('/tryme#own-code');
          }}
        >
          Use it with your own code
        </Button>
      </div>
    </Dialog>
  );
}
