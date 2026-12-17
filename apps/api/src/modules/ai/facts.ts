import type { ComponentKind, GraphNode, RiskPolicy, RunStatus } from '@bifrost/shared';
import {
  ChangeAnalysis,
  EvidenceRecord,
  ValidationRun,
  type IChangeAnalysis,
  type IEvidenceRecord,
  type IPullRequest,
  type IRiskAssessment,
  type IValidationRun,
} from '../../db/models';

/**
 * What an explanation may be built from: stored results, never source code. The built-in text, the
 * input of the language model and the comment on GitHub all start here, so they cannot tell
 * different stories.
 */

export type EvidenceFact = Pick<
  IEvidenceRecord,
  | 'evidenceId'
  | 'key'
  | 'category'
  | 'checkName'
  | 'status'
  | 'severity'
  | 'required'
  | 'executor'
  | 'title'
  | 'summary'
  | 'source'
  | 'details'
  | 'relatedNodeIds'
  | 'reproduce'
>;

export interface ComponentFact {
  nodeId: string;
  name: string;
  kind: ComponentKind | null;
  repoKey: string;
}

export interface ExplanationFacts {
  /** The name people know the repository by, and the key that evidence and graph use for it. */
  repository: string;
  repoKey: string;
  number: number;
  title: string;
  headSha: string;
  assessment: Pick<
    IRiskAssessment,
    | 'decision'
    | 'score'
    | 'band'
    | 'decisionReasons'
    | 'factors'
    | 'gates'
    | 'impactCoverage'
    | 'missingRequired'
    | 'unknowns'
  > & { policy: Pick<RiskPolicy, 'blockAtScore' | 'warnAtScore'> };
  /** In the order of the evidence ids. */
  evidence: EvidenceFact[];
  components: ComponentFact[];
  /** What the analysis could not see. */
  limitations: string[];
  /** Commit at which each repository was read. Lines of evidence are only right at that commit. */
  commits: Record<string, string>;
  run: { status: RunStatus; error: string | null } | null;
}

type RunFacts = Pick<IValidationRun, '_id' | 'analysisId' | 'status' | 'error'>;
type AnalysisFacts = Pick<
  IChangeAnalysis,
  '_id' | 'impact' | 'impactGraph' | 'limitations' | 'snapshots'
>;

export async function loadFacts(
  pullRequest: IPullRequest,
  assessment: IRiskAssessment,
): Promise<ExplanationFacts> {
  const { organizationId, validationRunId } = assessment;
  const [evidence, run] = await Promise.all([
    EvidenceRecord.find({ organizationId, validationRunId })
      .sort({ sequence: 1 })
      .lean<IEvidenceRecord[]>(),
    ValidationRun.findOne({ _id: validationRunId, organizationId })
      .select('analysisId status error')
      .lean<RunFacts>(),
  ]);
  const analysis = run
    ? await ChangeAnalysis.findOne({ _id: run.analysisId, organizationId })
        .select('impact impactGraph limitations snapshots')
        .lean<AnalysisFacts>()
    : null;

  const commits: Record<string, string> = {};
  for (const { repoKey, sha } of analysis?.snapshots ?? []) if (sha) commits[repoKey] = sha;
  commits[pullRequest.repoKey] = assessment.headSha;

  return {
    repository: pullRequest.repoFullName,
    repoKey: pullRequest.repoKey,
    number: pullRequest.number,
    title: pullRequest.title,
    headSha: assessment.headSha,
    assessment,
    evidence,
    components: (analysis?.impactGraph.nodes ?? []).flatMap(toComponent),
    limitations: [
      ...new Set([...(analysis?.limitations ?? []), ...(analysis?.impact.limitations ?? [])]),
    ],
    commits,
    run: run ? { status: run.status, error: run.error } : null,
  };
}

function toComponent(node: GraphNode): ComponentFact[] {
  if (node.kind !== 'component' || !node.repoKey) return [];
  const kind = node.meta?.kind;
  return [
    {
      nodeId: node.id,
      name: node.label,
      kind: typeof kind === 'string' ? (kind as ComponentKind) : null,
      repoKey: node.repoKey,
    },
  ];
}
