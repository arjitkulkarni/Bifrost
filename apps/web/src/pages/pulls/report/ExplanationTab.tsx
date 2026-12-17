import type { ReactNode } from 'react';
import { ScrollText } from 'lucide-react';
import type { EvidenceRecordDTO } from '@bifrost/shared';
import { CopyButton, EmptyState } from '@/components/ui';
import type { PullRequestReport } from '@/data/types';
import { shortSha } from '@/lib/format';
import { Cited, EvidenceRef, StatusIcon, When } from './links';

/**
 * The written explanation. It says on top who wrote it: fixed rules, because the Grok provider is
 * not connected. Every claim links to the evidence it restates.
 */
export function ExplanationTab({ report }: { report: PullRequestReport }) {
  const { ai, evidence, progress } = report;
  if (!ai)
    return (
      <EmptyState
        icon={<ScrollText aria-hidden />}
        title={progress ? 'Written when the checks finish' : 'No explanation yet'}
        description={
          progress
            ? 'The explanation restates evidence, so it waits until every check has reported.'
            : 'Run the checks to get evidence to explain.'
        }
      />
    );

  const find = (id: string | undefined) => evidence.find((e) => e.evidenceId === id);
  return (
    <div className="grid items-start gap-x-12 gap-y-8 lg:grid-cols-[minmax(0,1fr)_19rem]">
      <article className="min-w-0 space-y-8">
        <section aria-labelledby="explanation-title">
          <h2 id="explanation-title" className="text-xl font-semibold">
            {ai.headline}
          </h2>
          <p className="mt-2 max-w-[70ch] leading-7 text-ink-3">
            <Cited evidence={evidence}>{ai.summary}</Cited>
          </p>
        </section>

        {ai.findings.length > 0 && (
          <Section title="What the checks found">
            <ol className="space-y-6">
              {ai.findings.map((finding) => (
                <li key={finding.evidenceIds.join() + finding.title}>
                  <Finding finding={finding} record={find(finding.evidenceIds[0])} all={evidence} />
                </li>
              ))}
            </ol>
          </Section>
        )}

        {ai.hypotheses.length > 0 && (
          <Section title="What could still change the result">
            <ul className="space-y-4">
              {ai.hypotheses.map((h) => (
                <li key={h.statement} className="flex gap-3">
                  <StatusIcon
                    status={find(h.evidenceIds[0])?.status ?? 'unknown'}
                    className="mt-1"
                  />
                  <div className="max-w-[68ch]">
                    <p className="text-ink-3">
                      <Cited evidence={evidence}>{h.statement}</Cited>{' '}
                      {h.evidenceIds.map((id) => (
                        <EvidenceRef key={id} id={id} evidence={evidence} />
                      ))}
                    </p>
                    <p className="mt-1 text-sm text-ink-muted">
                      To find out: <Cited evidence={evidence}>{h.howToVerify}</Cited>
                    </p>
                  </div>
                </li>
              ))}
            </ul>
          </Section>
        )}
      </article>

      <aside className="space-y-7 border-line text-sm lg:border-l lg:pl-8">
        <section aria-labelledby="explanation-source">
          <h2 id="explanation-source" className="font-semibold">
            Written by fixed rules
          </h2>
          <p className="mt-1.5 text-ink-4">
            The Grok provider is not connected, so no language model was called. Each sentence is
            put together from evidence records. It describes the decision and has no influence on
            it.
          </p>
          <p className="mt-2 text-[0.8125rem] text-ink-muted">
            For commit <span className="font-mono">{shortSha(ai.headSha)}</span>,{' '}
            <When at={ai.createdAt} />
          </p>
        </section>
        {ai.remediationPlan.length > 0 && (
          <SideList title="To get this released" items={ai.remediationPlan} evidence={evidence} />
        )}
        <SideList title="For the reviewer" items={ai.reviewerChecklist} evidence={evidence} />
        <CopyButton value={ai.prSummaryMarkdown} what="summary as Markdown" size="md">
          Copy summary as Markdown
        </CopyButton>
      </aside>
    </div>
  );
}

const Section = ({ title, children }: { title: string; children: ReactNode }) => (
  <section>
    <h2 className="border-b border-line pb-2 text-[0.9375rem] font-semibold">{title}</h2>
    <div className="pt-4">{children}</div>
  </section>
);

type Analysis = NonNullable<PullRequestReport['ai']>;

function Finding({
  finding,
  record,
  all,
}: {
  finding: Analysis['findings'][number];
  record: EvidenceRecordDTO | undefined;
  all: readonly EvidenceRecordDTO[];
}) {
  return (
    <div className="flex gap-3">
      <StatusIcon status={record?.status ?? 'unknown'} className="mt-1 size-5" />
      <div className="min-w-0 max-w-[68ch]">
        <h3 className="flex flex-wrap items-center gap-x-2.5 gap-y-1 font-semibold">
          {finding.title}
          {finding.evidenceIds.map((id) => (
            <EvidenceRef key={id} id={id} evidence={all} />
          ))}
        </h3>
        <p className="mt-1 text-ink-3">
          <Cited evidence={all}>{finding.explanation}</Cited>
        </p>
        {finding.remediation.map((text) => (
          <p key={text} className="mt-2 border-l-2 border-accent pl-3 text-sm text-ink-3">
            {text}
          </p>
        ))}
        {finding.verificationSteps.map((text) => (
          <p key={text} className="mt-2 text-sm break-words text-ink-muted">
            <Cited evidence={all}>{text}</Cited>
          </p>
        ))}
      </div>
    </div>
  );
}

function SideList({
  title,
  items,
  evidence,
}: {
  title: string;
  items: readonly string[];
  evidence: readonly EvidenceRecordDTO[];
}) {
  return (
    <section>
      <h2 className="font-semibold">{title}</h2>
      <ul className="mt-2 space-y-2 text-ink-4">
        {items.map((text) => (
          <li key={text} className="border-l-2 border-line pl-3">
            <Cited evidence={evidence}>{text}</Cited>
          </li>
        ))}
      </ul>
    </section>
  );
}
