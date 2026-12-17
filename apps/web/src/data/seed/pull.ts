import type {
  ApprovalAction,
  ChangedFileDTO,
  ChangedNode,
  DependencyGraph,
  EvidenceCategory,
  EvidenceDraft,
  EvidenceRecordDTO,
  EvidenceStatus,
  ReleaseOutcome,
  ValidationRunDTO,
} from '@bifrost/shared';
import { computeImpact } from '../impact';
import { formatEvidenceId, nodeId, stableId, stableSha } from '../ids';
import { scoreRisk, type RiskScore } from '@bifrost/engine/risk';
import { DEFAULT_POLICY } from '../policy';
import type { StoredApproval, StoredFix, StoredPull, StoredRelease } from '../types';
import { impactCheck } from './evidence';
import type { ComponentSpec } from './graphBuilder';
import { PEOPLE, type PersonKey } from './people';

/**
 * Turns a pull request written as facts (files, check results, who reviewed) into a stored pull
 * request. Impact comes from walking the project graph and decisions come from the risk model.
 * Neither can be typed into a spec.
 */

export type FileSpec = [
  path: string,
  status: ChangedFileDTO['status'],
  additions: number,
  deletions: number,
];

export interface ApprovalSpec {
  by: PersonKey;
  action: ApprovalAction;
  comment?: string;
  hoursAfterOpen: number;
  /** Recorded against the commit before the current one, so it no longer counts. */
  onPreviousHead?: boolean;
}

export interface PullSpec {
  number: number;
  title: string;
  body: string;
  author: PersonKey;
  branch: string;
  openedDaysAgo: number;
  /** Minutes from opening to the first decision. */
  decisionMinutes: number;
  files: FileSpec[];
  /** Graph nodes that changed beyond the files themselves. */
  contractChanged?: Array<[endpoint: string, detail: string]>;
  schemaChanged?: Array<[collection: string, detail: string]>;
  envAdded?: string[];
  limitations?: string[];
  unresolved?: Array<{ file: string; line: number; message: string }>;
  evidence: EvidenceDraft[];
  fix?: {
    title: string;
    commitMessage: string;
    description: string;
    files: FileSpec[];
    results: EvidenceDraft[];
  };
  /** What the checks said on the previous commit, by category. Needed for approvals recorded there. */
  previousHead?: {
    hoursAfterOpen: number;
    message: string;
    results: Partial<Record<EvidenceCategory, EvidenceStatus>>;
  };
  approvals?: ApprovalSpec[];
  finished?: { state: 'merged' | 'closed'; hoursAfterOpen: number; by: PersonKey };
  release?: { outcome: ReleaseOutcome; note: string; recordedHoursAfterMerge?: number };
}

export interface RepoContext {
  projectId: string;
  repoKey: string;
  graph: DependencyGraph;
  components: ComponentSpec[];
  /** Milliseconds since the epoch that "days ago" counts back from. */
  anchor: number;
}

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const iso = (ms: number) => new Date(ms).toISOString();

export const criticalityOf = (components: readonly ComponentSpec[]) =>
  Object.fromEntries(components.map((c) => [c.id, c.criticality]));

function changedNodes(spec: PullSpec, { repoKey, graph }: RepoContext): ChangedNode[] {
  const byFile = new Map(
    graph.nodes.filter((n) => n.repoKey === repoKey && n.file).map((n) => [n.file!, n]),
  );
  const out: ChangedNode[] = [];
  for (const [path, status] of spec.files) {
    const node = byFile.get(path);
    if (!node) continue;
    const reason =
      node.kind === 'migration'
        ? 'migration_added'
        : status === 'added'
          ? 'file_added'
          : status === 'removed'
            ? 'file_removed'
            : 'file_modified';
    out.push({ nodeId: node.id, reason });
  }
  for (const [endpoint, detail] of spec.contractChanged ?? []) {
    out.push({ nodeId: `endpoint:${repoKey}:${endpoint}`, reason: 'contract_changed', detail });
  }
  for (const [collection, detail] of spec.schemaChanged ?? []) {
    out.push({ nodeId: nodeId.collection(collection), reason: 'schema_changed', detail });
  }
  for (const key of spec.envAdded ?? [])
    out.push({ nodeId: nodeId.envVar(repoKey, key), reason: 'env_added' });
  return out;
}

const toChanges = (files: readonly FileSpec[], { repoKey, graph }: RepoContext): ChangedFileDTO[] =>
  files.map(([path, status, additions, deletions]) => ({
    repoKey,
    path,
    status,
    additions,
    deletions,
    componentNodeId:
      graph.nodes.find((n) => n.repoKey === repoKey && n.file === path)?.componentId ?? null,
  }));

export function buildPull(
  spec: PullSpec,
  ctx: RepoContext,
): { pull: StoredPull; release: StoredRelease | null; assessment: RiskScore } {
  const { repoKey, projectId, anchor } = ctx;
  const ref = `${repoKey}#${spec.number}`;
  const id = stableId(`pr:${ref}`);
  const opened = anchor - spec.openedDaysAgo * DAY;
  const pushed = opened + (spec.previousHead?.hoursAfterOpen ?? 0) * HOUR;
  const runMs = Math.max(
    45_000,
    spec.evidence.reduce((ms, e) => ms + (e.durationMs ?? 0), 0),
  );
  const assessed = pushed + spec.decisionMinutes * 60_000;
  const started = assessed - Math.min(runMs, spec.decisionMinutes * 45_000);
  const finishedAt = spec.finished ? opened + spec.finished.hoursAfterOpen * HOUR : null;
  const headSha = stableSha(`${ref}@head`);
  const baseSha = stableSha(`${ref}@base`);
  const runId = stableId(`run:${ref}`);

  const impact = computeImpact(ctx.graph, changedNodes(spec, ctx), spec.limitations);
  const unresolved = spec.unresolved ?? [];
  const drafts = [
    ...spec.evidence,
    impactCheck({
      repoKey,
      about: impact.changed.map((c) => c.nodeId),
      status: unresolved.length > 0 ? 'unknown' : 'passed',
      severity: unresolved.length > 0 ? 'low' : 'info',
      required: false,
      title:
        unresolved.length > 0
          ? 'Some dependencies could not be resolved'
          : 'Every changed file is on the dependency map',
      summary:
        unresolved.length > 0
          ? unresolved.map((u) => `${u.file}:${u.line} ${u.message}`).join(' ')
          : `${impact.changed.length} changed and ${impact.impacted.length - impact.changed.length} dependent parts found across ${impact.affectedComponents.length} components.`,
      durationMs: 1_840,
      impact: {
        changedNodes: impact.changed.length,
        affectedNodes: impact.impacted.length - impact.changed.length,
        unresolved,
      },
    }),
  ];
  const evidence = drafts.map<EvidenceRecordDTO>((d, i) => ({
    ...d,
    source: { ...d.source, baseSha, headSha },
    ...(d.durationMs !== undefined
      ? { startedAt: iso(started), finishedAt: iso(Math.min(assessed, started + d.durationMs)) }
      : {}),
    id: stableId(`evidence:${ref}:${d.key}`),
    evidenceId: formatEvidenceId(i + 1),
    projectId,
    pullRequestId: id,
    validationRunId: runId,
    headSha,
    createdAt: iso(assessed),
  }));

  const criticality = criticalityOf(ctx.components);
  const assess = (records: EvidenceRecordDTO[]) =>
    scoreRisk({
      evidence: records,
      impact,
      componentCriticality: criticality,
      policy: DEFAULT_POLICY,
    });
  const assessment = assess(evidence);
  const previous = spec.previousHead;
  const previousDecision = previous
    ? assess(evidence.map((e) => ({ ...e, status: previous.results[e.category] ?? e.status })))
        .decision
    : null;

  const approvals = (spec.approvals ?? []).map<StoredApproval>((a, i) => ({
    id: stableId(`approval:${ref}:${i}`),
    headSha: a.onPreviousHead ? stableSha(`${ref}@previous`) : headSha,
    action: a.action,
    comment: a.comment ?? '',
    user: { id: PEOPLE[a.by].id, name: PEOPLE[a.by].name },
    role: PEOPLE[a.by].role,
    decisionAtTime: a.onPreviousHead ? previousDecision : assessment.decision,
    createdAt: iso(opened + a.hoursAfterOpen * HOUR),
  }));

  const ranOnRunner = evidence.some((e) => e.executor === 'runner' && e.durationMs !== undefined);
  const run: ValidationRunDTO = {
    id: runId,
    pullRequestId: id,
    headSha,
    status: 'completed',
    trigger: 'webhook',
    runner: ranOnRunner ? 'github_actions' : 'static_only',
    externalRunId: null,
    externalRunUrl: null,
    checksPlanned: evidence.length,
    checksCompleted: evidence.filter((e) => e.status !== 'not_run').length,
    startedAt: iso(started),
    finishedAt: iso(assessed),
    error: null,
    createdAt: iso(started - 20_000),
  };

  const fix: StoredFix | null = spec.fix
    ? { ...spec.fix, files: toChanges(spec.fix.files, ctx) }
    : null;
  const updated = Math.max(
    assessed,
    finishedAt ?? 0,
    ...approvals.map((a) => Date.parse(a.createdAt)),
  );
  const pull: StoredPull = {
    id,
    projectId,
    repositoryId: stableId(`repo:${repoKey}`),
    repoKey,
    number: spec.number,
    title: spec.title,
    body: spec.body,
    author: PEOPLE[spec.author].login,
    baseBranch: 'main',
    headBranch: spec.branch,
    baseSha,
    headSha,
    githubState: spec.finished?.state ?? 'open',
    openedAt: iso(opened),
    updatedAt: iso(updated),
    decidedAt: iso(opened + spec.decisionMinutes * 60_000),
    assessedAt: iso(assessed),
    mergedAt: spec.finished?.state === 'merged' ? iso(finishedAt!) : null,
    mergedBy: spec.finished?.state === 'merged' ? PEOPLE[spec.finished.by].name : null,
    changes: toChanges(spec.files, ctx),
    impact,
    runs: [run],
    evidence,
    overrides: {},
    arrived: null,
    fix,
    approvals,
    events: previous
      ? [
          {
            at: iso(pushed),
            type: 'commit',
            title: `New commit ${headSha.slice(0, 7)}`,
            detail: previous.message,
            actor: PEOPLE[spec.author].login,
          },
        ]
      : [],
    frozen: spec.finished ? { policy: DEFAULT_POLICY, criticality } : null,
  };
  return { pull, release: buildRelease(spec, ref, pull), assessment };
}

function buildRelease(spec: PullSpec, ref: string, pull: StoredPull): StoredRelease | null {
  if (!pull.mergedAt) return null;
  const merged = Date.parse(pull.mergedAt);
  const mergeSha = stableSha(`${ref}@merge`);
  const outcome = spec.release ?? { outcome: 'pending' as const, note: '' };
  const pending = outcome.outcome === 'pending';
  return {
    id: stableId(`release:${ref}`),
    pullRequestId: pull.id,
    mergeSha,
    outcome: outcome.outcome,
    outcomeNote: outcome.note,
    incidentUrl: null,
    outcomeRecordedAt: pending
      ? null
      : iso(merged + (outcome.recordedHoursAfterMerge ?? 26) * HOUR),
    deployments: [
      {
        id: stableId(`deployment:${ref}`),
        provider: 'github',
        environment: 'production',
        url: null,
        state: outcome.outcome === 'rolled_back' ? 'inactive' : 'success',
        sha: mergeSha,
        createdAt: iso(merged + 9 * 60_000),
      },
    ],
  };
}
