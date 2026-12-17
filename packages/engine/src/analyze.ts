/**
 * Runs the whole static analysis of one pull request, from repository models to a validation plan.
 *
 *   models ─▶ dependency graph (base, head) ─▶ contract diff ─▶ contract, migration and
 *   environment checks ─▶ changed nodes ─▶ impact ─▶ plan
 *
 * Nothing is executed here and nothing is decided here. The result says what the change reaches,
 * what is already proven wrong or right by reading the code, which checks still have to run, and
 * what the analysis could not see. The release decision is made by `assessRisk`.
 *
 * Pure: the same input gives the same output, and the input is never changed. The output is plain
 * JSON that does not share any object with the input.
 */
import type { EvidenceDraft } from '@bifrost/shared';
import { findRepo, isRepositoryLimit, listText, plural, sortedUnique } from './checks/common';
import { checkEnvironment } from './checks/environment';
import { withUniqueKeys } from './checks/evidenceKeys';
import { analyzeMigrations } from './checks/migrations';
import { checkContracts, diffEndpointContracts } from './contracts';
import { buildDependencyGraph } from './graph/buildGraph';
import { deriveChangedNodes } from './graph/changedNodes';
import { traceImpact } from './graph/impact';
import { impactEvidence } from './graph/impactEvidence';
import { planValidation } from './plan/planner';
import type { ChangeAnalysisInput, ChangeAnalysisResult, RepoModel } from './types';
import { toPlainJson } from './util/plainJson';

export function analyzeChange(input: ChangeAnalysisInput): ChangeAnalysisResult {
  const { base, head, changes, prRepoKey, baseSha, headSha, environmentKeys } = input;
  if (!findRepo(head, prRepoKey)) {
    // Without it every check would find nothing, which must not look like an analysis result.
    throw new RangeError(
      `analyzeChange needs the head model of ${prRepoKey}, the repository of the pull request`,
    );
  }

  const before = buildDependencyGraph(base);
  const { graph, links } = buildDependencyGraph(head);
  const contractChanges = diffEndpointContracts(base, head);

  const pullRequest = { base, head, prRepoKey, baseSha, headSha };
  const checks: EvidenceDraft[] = [
    ...checkContracts({
      ...pullRequest,
      baseLinks: before.links,
      headLinks: links,
      contractChanges,
      changes,
    }),
    ...analyzeMigrations({ ...pullRequest, changes }),
    ...checkEnvironment({ ...pullRequest, ...(environmentKeys ? { environmentKeys } : {}) }),
  ];

  const changed = deriveChangedNodes({ base, head, changes, contractChanges, graph });
  // Removed files and endpoints are gone from the head graph; their dependents are in the base one.
  const { impact: traced, openMounts } = traceImpact(graph, changed, { baseGraph: before.graph });
  // The risk assessment reads limitations from the impact, so they have to be complete there too.
  const limitations = [...inputLimitations(input), ...traced.limitations];
  const impact = { ...traced, limitations };
  const overview = impactEvidence({
    head,
    graph,
    baseGraph: before.graph,
    changes,
    impact,
    openMounts,
    prRepoKey,
    baseSha,
    headSha,
  });

  return toPlainJson({
    graph,
    impact,
    staticEvidence: withUniqueKeys(overview ? [...checks, overview] : checks),
    plan: planValidation({
      head,
      changes,
      impact,
      graph,
      prRepoKey,
      previewConfigured: input.previewConfigured,
      staticEvidence: checks,
    }),
    contractChanges,
    limitations,
  });
}

/**
 * What the comparison itself lacks. Gaps of the head are part of the dependency graph; this adds
 * gaps that exist only at the base, where they can hide a change.
 */
function inputLimitations({ base, head, changes, prRepoKey }: ChangeAnalysisInput): string[] {
  const statements: string[] = [];
  const previous = findRepo(base, prRepoKey);
  const current = findRepo(head, prRepoKey);
  if (!previous) {
    statements.push(
      `There is no base version of ${prRepoKey} to compare with, so everything in it counts as new`,
    );
  } else {
    const isCut = (model?: RepoModel) => model?.diagnostics.some(isRepositoryLimit) ?? false;
    if (isCut(previous) && !isCut(current)) {
      statements.push(
        `Not all files of ${prRepoKey} were loaded at the base commit, so some of its code may be wrongly seen as new`,
      );
    }
    const unreadNow = new Set(unreadFiles(current));
    const unreadBefore = unreadFiles(previous).filter((file) => !unreadNow.has(file));
    if (unreadBefore.length > 0) {
      statements.push(
        `${plural(unreadBefore.length, 'file')} of ${prRepoKey} could not be read completely at the base commit, so some changes may not have been noticed: ${listText(unreadBefore)}`,
      );
    }
  }

  const loaded = new Set(head.map((m) => m.repoKey));
  const missing = sortedUnique(changes.map((c) => c.repoKey).filter((key) => !loaded.has(key)));
  if (missing.length > 0) {
    statements.push(
      `Changed files of ${listText(missing)} were not analysed, because the repository was not loaded`,
    );
  }
  return statements;
}

const unreadFiles = (model: RepoModel | undefined): string[] =>
  sortedUnique(
    (model?.diagnostics ?? []).flatMap((d) =>
      d.code === 'parse_error' && d.location ? [d.location.file] : [],
    ),
  );
