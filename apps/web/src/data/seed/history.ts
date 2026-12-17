import type {
  ComponentKind,
  EvidenceDraft,
  EvidenceStatus,
  ImpactAnalysis,
  Severity,
} from '@bifrost/shared';
import { computeImpact } from '../impact';
import { nodeId, stableHex } from '../ids';
import type { ContractDetails } from '../types';
import {
  contractCheck,
  environmentCheck,
  migrationCheck,
  previewCheck,
  runnerCheck,
  securityCheck,
} from './evidence';
import { PASSED_TEXT, PROBLEM_TITLES, PROFILES, RESPONSES } from './history.profiles';
import type { HistoryCheck, HistoryRow } from './history.rows';
import type { PersonKey } from './people';
import type { FileSpec, PullSpec, RepoContext } from './pull';

/** Expands a history row into the evidence a repository of that kind would have produced. */

const titleFor = (check: HistoryCheck, status: EvidenceStatus) =>
  status === 'passed'
    ? PASSED_TEXT[check][0]
    : status === 'not_run'
      ? 'No result for this commit'
      : PROBLEM_TITLES[check];

/** A stable pseudo-random number from the row, so that durations differ but never change. */
const pick = (seed: string, min: number, max: number) =>
  min + ((parseInt(stableHex(seed, 6), 16) % 1000) / 1000) * (max - min);

const CHECK_MS: Record<HistoryCheck, [number, number]> = {
  contract: [380, 900],
  tests: [5_200, 22_000],
  typecheck: [6_000, 11_500],
  build: [13_000, 24_000],
  environment: [180, 420],
  preview: [1_900, 4_800],
  migration: [1_800, 9_000],
  security: [900, 2_100],
  integration: [26_000, 55_000],
};

function buildEvidence(
  row: HistoryRow,
  ctx: RepoContext,
  impact: ImpactAnalysis,
  changedIds: readonly string[],
): EvidenceDraft[] {
  const profile = PROFILES[row.repo]!;
  const affected = impact.affectedComponents;
  const own = affected.filter((id) => id.startsWith(`component:${row.repo}:`));
  const others = affected.filter((id) => !own.includes(id));
  const checks = [...profile.checks];
  if (row.schema) checks.push('migration');
  for (const extra of Object.keys(row.found ?? {}) as HistoryCheck[])
    if (!checks.includes(extra)) checks.push(extra);

  return checks.map((check) => {
    const [status, severity, summary] =
      row.found?.[check] ??
      (['passed', 'info', PASSED_TEXT[check][1]] as [EvidenceStatus, Severity, string]);
    const [min, max] = CHECK_MS[check];
    const common = {
      repoKey: row.repo,
      about: [...changedIds, ...own],
      status,
      severity,
      title: titleFor(check, status),
      summary,
      durationMs: Math.round(pick(`${row.repo}${row.number}${check}`, min, max)),
    };
    const total = profile.tests - Math.floor(row.opened / 7);
    const failed = status === 'failed' ? Number(/^(\d+) of/.exec(summary)?.[1] ?? 1) : 0;
    const exitCode = status === 'failed' ? 1 : status === 'not_run' ? null : 0;
    switch (check) {
      case 'contract':
        return contractCheck({
          ...common,
          about: [...changedIds, ...(others.length > 0 ? others : own)],
          contract: {
            ...contractFor(
              row.contract?.endpoint ?? endpointFor(impact, changedIds, ctx) ?? profile.endpoint,
              ctx,
            ),
            ...row.contract,
          },
        });
      case 'tests':
      case 'integration':
        return runnerCheck(check, {
          ...common,
          run: {
            command: check === 'tests' ? 'npm test' : 'npm run test:integration',
            exitCode,
            ...(status === 'not_run'
              ? {}
              : {
                  total: check === 'tests' ? total : 14,
                  passed: (check === 'tests' ? total : 14) - failed,
                  failed,
                  skipped: 0,
                }),
          },
        });
      case 'typecheck':
        return runnerCheck('typecheck', {
          ...common,
          run: { command: 'npm run typecheck', exitCode },
        });
      case 'build':
        return runnerCheck('build', { ...common, run: { command: 'npm run build', exitCode } });
      case 'environment': {
        // Environment findings start with the name of the variable they are about.
        const key = status === 'passed' ? undefined : /^[A-Z][A-Z_]+/.exec(summary)?.[0];
        const defined = key ? [...profile.variables, key] : profile.variables;
        return environmentCheck({
          ...common,
          environment: {
            required: defined,
            environments: { production: defined, preview: profile.variables },
            missing: key ? [{ environment: 'preview', key }] : [],
          },
        });
      }
      case 'preview':
        return previewCheck({
          ...common,
          required: false,
          preview: {
            deployment: status === 'not_run' ? null : `${row.repo.split('/')[1]} preview`,
            routes: [
              {
                path: profile.route,
                expectStatus: 200,
                status: status === 'not_run' ? null : status === 'failed' ? 502 : 200,
                durationMs:
                  status === 'not_run'
                    ? null
                    : Math.round(
                        status === 'warning' ? 1_800 : pick(`${row.number}route`, 90, 420),
                      ),
              },
            ],
          },
        });
      case 'security':
        return securityCheck({
          ...common,
          security: { scannedFiles: row.files.length + 1, findings: [] },
        });
      case 'migration':
        return migrationCheck({
          ...common,
          about: [nodeId.collection(row.schema!), ...own],
          migration: {
            file: `migrations/${row.number}-${row.schema}.js`,
            operations: [
              { kind: 'updateData', collection: row.schema!, destructive: false, line: 8 },
            ],
            hasDown: true,
            destructive: false,
            up: { status: 'passed', documents: 500, durationMs: 1_400 },
            down: {
              status,
              documents: 500,
              durationMs: 1_300,
              mismatches: status === 'failed' ? 12 : 0,
            },
          },
        });
    }
  });
}

/**
 * The endpoint a contract check is about: one that the change reaches and somebody calls, or for
 * a client, one that the changed files call themselves.
 */
function endpointFor(
  impact: ImpactAnalysis,
  changedIds: readonly string[],
  { graph }: RepoContext,
): string | undefined {
  const called = new Set(graph.edges.filter((e) => e.kind === 'consumes').map((e) => e.to));
  let target = impact.impacted.find((n) => called.has(n.nodeId))?.nodeId;
  const queue = [...changedIds];
  for (const id of queue) {
    if (target) break;
    for (const edge of graph.edges.filter((e) => e.from === id)) {
      if (edge.kind === 'consumes') target ??= edge.to;
      else if (edge.kind === 'imports' && !queue.includes(edge.to)) queue.push(edge.to);
    }
  }
  return graph.nodes.find((n) => n.id === target)?.label;
}

/** Where the endpoint is served and who calls it, looked up in the project graph. */
function contractFor(
  endpoint: string,
  { graph, repoKey }: RepoContext,
): Partial<ContractDetails> & Pick<ContractDetails, 'endpoint' | 'producer'> {
  const node = graph.nodes.find((n) => n.kind === 'endpoint' && n.label === endpoint);
  const served = graph.edges.find((e) => e.kind === 'serves' && e.from === node?.id)?.provenance
    .location;
  const [shape, reads] = RESPONSES[endpoint] ?? ['unknown', 'response'];
  const consumers = graph.edges
    .filter((e) => e.kind === 'consumes' && e.to === node?.id)
    .flatMap(({ provenance: { location } }) =>
      location
        ? [{ repoKey: location.repoKey, file: location.file, line: location.line, reads }]
        : [],
    );
  return {
    endpoint,
    producer: {
      repoKey: node?.repoKey ?? repoKey,
      file: served?.file ?? '',
      line: served?.line ?? 1,
    },
    before: shape,
    after: shape,
    consumers,
  };
}

const REVIEWERS: PersonKey[] = ['tobias', 'ines', 'mara'];
const LEAD_KINDS: ComponentKind[] = ['backend', 'service', 'database'];

export function expandHistory(row: HistoryRow, ctx: RepoContext): PullSpec {
  const ref = `${row.repo}#${row.number}`;
  const files: FileSpec[] = row.files.map((path) => [
    path,
    'modified',
    Math.round(pick(`${ref}${path}+`, 4, 62)),
    Math.round(pick(`${ref}${path}-`, 1, 34)),
  ]);
  if (row.schema)
    files.push([
      `migrations/${row.number}-${row.schema}.js`,
      'added',
      Math.round(pick(`${ref}m`, 12, 36)),
      0,
    ]);

  const changed = row.files.map((path) => nodeId.module(row.repo, path));
  const schemaNode = row.schema ? [nodeId.collection(row.schema)] : [];
  const impact = computeImpact(
    ctx.graph,
    [...changed, ...schemaNode].map((id) => ({ nodeId: id, reason: 'file_modified' as const })),
  );
  const isService = ctx.components.some(
    (c) => c.repoKey === row.repo && LEAD_KINDS.includes(c.kind),
  );
  const reviewer = REVIEWERS[(row.number + (isService ? 1 : 0)) % 2]!;
  const slug = row.title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .split('-')
    .slice(0, 4)
    .join('-');

  return {
    number: row.number,
    title: row.title,
    body: row.note && row.closed ? row.note : `${row.title}. Changes ${row.files.join(' and ')}.`,
    author: row.by,
    branch: slug,
    openedDaysAgo: row.opened,
    decisionMinutes: Math.round(pick(`${ref}minutes`, 3.2, 13.5) * 10) / 10,
    files,
    schemaChanged: row.schema ? [[row.schema, 'stored shape changes']] : [],
    evidence: buildEvidence(row, ctx, impact, changed),
    approvals: row.closed
      ? [
          {
            by: reviewer,
            action: 'request_changes',
            comment: 'The checks found a real problem. Please split this up.',
            hoursAfterOpen: row.hours * 0.6,
          },
        ]
      : row.override
        ? [
            {
              by: 'mara',
              action: 'override_approve',
              comment: row.override,
              hoursAfterOpen: row.hours * 0.8,
            },
          ]
        : [{ by: reviewer, action: 'approve', hoursAfterOpen: row.hours * 0.7 }],
    finished: {
      state: row.closed ? 'closed' : 'merged',
      hoursAfterOpen: row.hours,
      by: row.override ? 'mara' : row.by,
    },
    release: {
      outcome: row.outcome ?? 'pending',
      note: row.note ?? '',
      recordedHoursAfterMerge: 24,
    },
  };
}
