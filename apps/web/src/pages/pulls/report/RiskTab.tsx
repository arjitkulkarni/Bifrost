import { CircleCheck, CircleDashed, OctagonX } from 'lucide-react';
import type { GateResult } from '@bifrost/shared';
import { Code, EmptyState, Panel } from '@/components/ui';
import { useProject } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { cn } from '@/lib/cn';
import { shortSha } from '@/lib/format';
import { ComponentCoverage } from './ComponentCoverage';
import { FactorBreakdown } from './FactorBreakdown';
import { Cited } from './links';

/** How the decision was calculated, from the gates down to each point of the score. */
export function RiskTab({ report }: { report: PullRequestReport }) {
  const { risk, evidence, pullRequest } = report;
  const project = useProject(pullRequest.projectId);
  if (!risk)
    return (
      <EmptyState
        title="No score for this commit"
        description={
          report.progress
            ? 'It is calculated once, when every check has answered.'
            : pullRequest.decision
              ? 'The calculation was deleted with its evidence after the retention period.'
              : 'It is calculated from evidence, and there is none yet.'
        }
      />
    );
  // A pull request that is finished was judged under the policy of its time, not today's.
  const limits = pullRequest.githubState === 'open' ? (project.data?.policy ?? null) : null;

  return (
    <div className="space-y-6">
      <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)]">
        <Panel
          id="gates"
          title="Gates"
          description="Checked first. One closed gate blocks the change at any score."
          padded={false}
        >
          <ul className="divide-y divide-line">
            {risk.gates.map((gate) => (
              <GateRow key={gate.gateId} gate={gate} report={report} />
            ))}
          </ul>
        </Panel>

        <div className="space-y-6">
          <section aria-labelledby="risk-reasons">
            <h2 id="risk-reasons" className="text-[0.9375rem] font-semibold">
              Why this decision
            </h2>
            <ol className="mt-3 space-y-2.5">
              {risk.decisionReasons.map((text) => (
                <li key={text} className="border-l-2 border-line pl-4 text-ink-3">
                  <Cited evidence={evidence}>{text}</Cited>
                </li>
              ))}
            </ol>
          </section>
          <section aria-labelledby="risk-unknowns">
            <h2 id="risk-unknowns" className="text-[0.9375rem] font-semibold">
              What is not known
            </h2>
            {risk.unknowns.length === 0 ? (
              <p className="mt-2 text-ink-4">
                Every check gave a result and the map has no known gaps.
              </p>
            ) : (
              <ul className="mt-3 space-y-2">
                {risk.unknowns.map((text) => (
                  <li key={text} className="flex gap-2.5 text-ink-3">
                    <CircleDashed aria-hidden className="mt-1 size-4 shrink-0 text-ink-muted" />
                    <span>
                      <Cited evidence={evidence}>{text}</Cited>
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </section>
          <ComparedWith report={report} />
        </div>
      </div>

      <FactorBreakdown risk={risk} evidence={evidence} limits={limits} />
      <ComponentCoverage report={report} />

      <p className="text-[0.8125rem] leading-6 text-ink-muted">
        Calculated by <Code>{risk.calculationVersion}</Code> under <Code>{risk.policyVersion}</Code>
        . The same inputs always give the same result; these inputs have the hash{' '}
        <Code wrap>{risk.inputHash.slice(0, 24)}</Code>. No language model takes part.
      </p>
    </div>
  );
}

/** Other repositories move on as well, so the commits that were compared are part of the result. */
function ComparedWith({ report: { comparedWith = [] } }: { report: PullRequestReport }) {
  if (comparedWith.length === 0) return null;
  return (
    <section aria-labelledby="risk-compared">
      <h2 id="risk-compared" className="text-[0.9375rem] font-semibold">
        Compared with
      </h2>
      <ul className="mt-2 space-y-1.5 text-ink-4">
        {comparedWith.map(({ repositoryId, repoFullName, branch, sha, movedOn }) => (
          <li key={repositoryId} className="[overflow-wrap:anywhere]">
            {repoFullName}, <Code wrap>{branch}</Code> at <Code>{shortSha(sha)}</Code>
            {movedOn && ', which has newer commits by now'}
          </li>
        ))}
      </ul>
    </section>
  );
}

function GateRow({ gate, report }: { gate: GateResult; report: PullRequestReport }) {
  const unproven =
    gate.passed &&
    (gate.evidenceIds.length === 0 ||
      report.evidence.some(
        (e) =>
          gate.evidenceIds.includes(e.evidenceId) &&
          (e.status === 'not_run' || e.status === 'unknown'),
      ));
  const Icon = !gate.passed ? OctagonX : unproven ? CircleDashed : CircleCheck;
  return (
    <li className={cn('flex gap-3 px-4 py-3.5 sm:px-5', !gate.passed && 'bg-danger-tint')}>
      <Icon
        aria-hidden
        className={cn(
          'mt-0.5 size-5 shrink-0',
          !gate.passed ? 'text-danger-fg' : unproven ? 'text-ink-muted' : 'text-success-fg',
        )}
      />
      <div className="min-w-0 text-sm">
        <p className="font-medium text-ink">{gate.description}</p>
        <p className="mt-0.5 text-ink-4">
          <Cited evidence={report.evidence}>{gate.message}</Cited>
        </p>
      </div>
    </li>
  );
}
