import type { GraphNode, ImpactedNode } from '@bifrost/shared';
import type { PullRequestReport } from '@/data/types';
import { Badge, STATUS_LOOK } from '@/components/ui';
import { JumpLink, StatusIcon, toEvidence } from './links';
import { CONFIDENCE, PASSIVE, REASON, pathSteps, whereIs } from './nodeWords';
import { awaitedFor, evidenceAbout } from './verdict';

/** Why one part is on the map: the path to it, how sure that path is, and what was checked. */
export function NodeDetail({
  report,
  node,
  impacted,
}: {
  report: PullRequestReport;
  node: GraphNode;
  impacted: ImpactedNode;
}) {
  const { impact, impactGraph, evidence, plan } = report;
  const changes = impact?.changed.filter((c) => c.nodeId === node.id) ?? [];
  const about = evidenceAbout(evidence, node.id);
  const viaComponent = node.componentId
    ? evidenceAbout(evidence, node.componentId).filter((e) => !about.includes(e))
    : [];
  const { word, meaning } = CONFIDENCE[impacted.confidence];
  const unproven = plan?.unvalidatedNodeIds.includes(node.id);
  const awaited = awaitedFor(report, node.id);

  return (
    <div className="space-y-4 text-[0.8125rem] leading-5">
      {whereIs(node) && (
        <p className="font-mono text-xs break-all text-ink-muted">{whereIs(node)}</p>
      )}

      {impacted.distance === 0 ? (
        <ul className="space-y-1">
          {changes.map((c) => (
            <li key={c.reason}>
              <span className="font-medium text-ink">{REASON[c.reason]}</span>
              {c.detail && <span className="text-ink-4">: {c.detail}</span>}
            </li>
          ))}
        </ul>
      ) : (
        impactGraph && (
          <div>
            <h4 className="font-semibold">How the change gets here</h4>
            <ol className="mt-2">
              {pathSteps(impactGraph, impacted).map(({ node: step, edge }, i) => (
                <li key={step.id} className="relative border-l border-line pb-2 pl-4 last:pb-0">
                  <span
                    aria-hidden
                    className="absolute top-[0.4rem] -left-[0.28rem] size-2 rounded-full border-2 border-accent bg-surface"
                  />
                  {i > 0 && (
                    <span className="block text-xs text-ink-muted">
                      {edge ? PASSIVE[edge.kind] : 'leads to'}
                      {edge?.confidence === 'inferred' && ' (inferred)'}
                    </span>
                  )}
                  <span className="font-medium break-words text-ink">{step.label}</span>
                  {edge?.provenance.location && (
                    <span className="block font-mono text-xs break-all text-ink-muted">
                      {edge.provenance.location.file}:{edge.provenance.location.line}
                    </span>
                  )}
                </li>
              ))}
            </ol>
            <p className="mt-3 text-ink-4">
              <Badge className="mr-1.5">{word}</Badge>
              {meaning}
            </p>
          </div>
        )
      )}

      <div>
        <h4 className="font-semibold">What was checked</h4>
        {awaited.length > 0 && (
          <p className="mt-1 text-ink-4">
            Waiting for {new Intl.ListFormat('en').format(awaited.map((check) => check.name))}.
          </p>
        )}
        {about.length + viaComponent.length + awaited.length === 0 && (
          <p className="mt-1 text-ink-4">
            {unproven
              ? 'Nothing. No check in the plan can validate this part.'
              : 'Nothing looked at this part on its own.'}
          </p>
        )}
        {about.length > 0 && <EvidenceLinks items={about} />}
        {viaComponent.length > 0 && (
          <>
            <p className="mt-2 text-ink-muted">
              {about.length > 0 ? 'And for the whole component:' : 'Only as part of its component:'}
            </p>
            <EvidenceLinks items={viaComponent} />
          </>
        )}
      </div>
    </div>
  );
}

const EvidenceLinks = ({ items }: { items: PullRequestReport['evidence'] }) => (
  <ul className="mt-1.5 space-y-1.5">
    {items.map((e) => (
      <li key={e.evidenceId} className="flex gap-2">
        <StatusIcon status={e.status} className="mt-0.5" />
        <span className="min-w-0">
          <JumpLink to={toEvidence(e.evidenceId)} jump={e.evidenceId}>
            {e.title}
          </JumpLink>{' '}
          <span className="whitespace-nowrap text-ink-muted">
            <span className="sr-only">{STATUS_LOOK[e.status].label}, </span>
            {e.evidenceId}
          </span>
        </span>
      </li>
    ))}
  </ul>
);
