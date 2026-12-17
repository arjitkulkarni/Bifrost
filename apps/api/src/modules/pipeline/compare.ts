import {
  analyzeChange,
  buildDependencyGraph,
  checkManifestPolicy,
  componentKeyForFile,
  type FileChange,
  type RepoModel,
} from '@bifrost/engine';
import { nodeId, type EvidenceDraft } from '@bifrost/shared';
import type { IChangeAnalysis, IPullRequest } from '../../db/models';
import { readEnvironmentNames } from './environment';
import { impactGraphOf } from './impactGraph';
import { scanForSecrets } from './secretScan';
import { readProjectCode, unreadEvidence, unreadLimitation, type ProjectCode } from './snapshots';

/** The analysis of one commit: everything that can be said by reading code, without running any. */

export type AnalysisContent = Omit<
  IChangeAnalysis,
  '_id' | 'organizationId' | 'projectId' | 'pullRequestId' | 'createdAt'
>;

export interface Comparison {
  analysis: AnalysisContent;
  /** In the order in which the evidence gets its numbers. */
  evidence: EvidenceDraft[];
}

export async function comparePullRequest(pullRequest: IPullRequest): Promise<Comparison> {
  const started = performance.now();
  const { repoKey, headSha } = pullRequest;
  const code = await readProjectCode(pullRequest);
  const [environment, secrets] = await Promise.all([
    readEnvironmentNames(pullRequest),
    scanForSecrets(code.access, code.changes, headSha),
  ]);
  const { base, head, others, changes, startSha, unread } = code;

  const result = analyzeChange({
    base: [base, ...others],
    head: [head, ...others],
    changes,
    prRepoKey: repoKey,
    baseSha: startSha,
    headSha,
    ...(environment.keys ? { environmentKeys: environment.keys } : {}),
    previewConfigured: isPreviewConfigured(head),
  });
  const manifest = checkManifestPolicy({
    repoKey,
    base: base.config,
    head: head.config,
    baseSha: startSha,
    headSha,
  });
  const picture = impactGraphOf(
    result.impact,
    result.graph,
    buildDependencyGraph([base, ...others]).graph,
  );
  // Gaps in what was loaded limit the impact as well, and the risk assessment reads them there.
  const gaps = unread.map(unreadLimitation);

  return {
    evidence: [
      ...result.staticEvidence,
      ...unread.map((repository) => unreadEvidence(repository, repoKey)),
      ...(secrets.evidence ? [secrets.evidence] : []),
      ...(manifest ? [manifest] : []),
    ].sort((a, b) => (a.key < b.key ? -1 : 1)),
    analysis: {
      baseSha: startSha,
      headSha,
      changes: changes.map((change) => describeChange(change, code)),
      impact: { ...result.impact, limitations: [...result.impact.limitations, ...gaps] },
      impactGraph: picture.graph,
      plan: result.plan,
      contractChanges: result.contractChanges,
      limitations: [
        ...new Set([
          ...result.limitations,
          ...gaps,
          ...environment.limitations,
          ...secrets.limitations,
          ...picture.limitations,
        ]),
      ],
      snapshots: code.snapshots,
      declaredCriticality: [head, ...others].flatMap(declaredCriticality),
      stats: {
        filesAnalysed: [head, ...others].reduce((sum, model) => sum + model.modules.length, 0),
        repositories: 1 + others.length,
        durationMs: Math.round(performance.now() - started),
      },
    },
  };
}

const isPreviewConfigured = ({ config }: RepoModel): boolean =>
  config !== null && config.preview.provider !== 'none' && config.preview.routes.length > 0;

/** A removed file belonged to a component, and the component may be gone together with it. */
function describeChange(
  change: FileChange,
  { base, head }: ProjectCode,
): IChangeAnalysis['changes'][number] {
  const configs = change.status === 'removed' ? [base.config, head.config] : [head.config];
  const key = configs
    .map((config) => componentKeyForFile(config, change.path))
    .find((found) => found !== undefined);
  return {
    repoKey: change.repoKey,
    path: change.path,
    status: change.status,
    ...(change.previousPath ? { previousPath: change.previousPath } : {}),
    additions: change.additions ?? 0,
    deletions: change.deletions ?? 0,
    componentNodeId: key ? nodeId.component(change.repoKey, key) : null,
  };
}

const declaredCriticality = ({ repoKey, config }: RepoModel) =>
  (config?.components ?? []).map(({ id, criticality }) => ({
    nodeId: nodeId.component(repoKey, id),
    criticality,
  }));
