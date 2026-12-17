/**
 * Plain-language statements about what the analysis could not see.
 *
 * `computeImpact` receives only the graph, so the builder stores counts on each repository node
 * and this module turns them into sentences, added up over all repositories.
 */
import type { DependencyGraph } from '@bifrost/shared';
import { isRepositoryLimit, listText, sortedUnique } from '../checks/common';
import type { Diagnostic, RepoModel } from '../types';

type NoticeCode = Diagnostic['code'] | 'unmatched_call' | 'ambiguous_call';

export interface Notice {
  code: NoticeCode;
  count: number;
  /** Limits that apply to the whole repository, with their numbers and reasons. */
  limits?: string[];
}

type Wording = (count: number, repos: readonly string[]) => string;

const counted =
  (one: string, many: string): Wording =>
  (count) =>
    count === 1 ? `1 ${one}` : `${count} ${many}`;

/** In order of how much each gap weakens the result. */
const WORDING: Record<NoticeCode, Wording> = {
  file_limit: (_count, repos) =>
    `Some files of ${listText(repos)} were not analysed because of size or count limits`,
  parse_error: counted(
    'file could not be parsed completely, so its dependencies may be incomplete',
    'files could not be parsed completely, so their dependencies may be incomplete',
  ),
  config_invalid: (_count, repos) =>
    `bifrost.config.json is invalid in ${listText(repos)}, so components there are unknown`,
  config_missing: (_count, repos) =>
    `bifrost.config.json is missing in ${listText(repos)}, so components there are unknown`,
  dynamic_route: counted(
    'route uses a computed path and was not mapped',
    'routes use computed paths and were not mapped',
  ),
  dynamic_url: counted(
    'API call uses a computed URL and was not matched to an endpoint',
    'API calls use computed URLs and were not matched to an endpoint',
  ),
  ambiguous_call: counted(
    'API call could belong to several endpoints or to another host and was not confirmed',
    'API calls could belong to several endpoints or to another host and were not confirmed',
  ),
  unmatched_call: counted(
    'API call matches no endpoint in the connected repositories',
    'API calls match no endpoint in the connected repositories',
  ),
  unknown_response_type: counted(
    'endpoint has a response type that could not be determined',
    'endpoints have response types that could not be determined',
  ),
  unknown_consumer_type: counted(
    'API call uses its response in a way that could not be followed completely',
    'API calls use their responses in ways that could not be followed completely',
  ),
  unresolved_import: counted(
    'import could not be resolved to a file, so the dependency is missing from the graph',
    'imports could not be resolved to files, so those dependencies are missing from the graph',
  ),
  unsupported_migration: counted(
    'migration contains operations that could not be interpreted',
    'migrations contain operations that could not be interpreted',
  ),
};

const CODES = Object.keys(WORDING) as NoticeCode[];

/** Counts what is missing in one repository. The same diagnostic reported twice counts once. */
export function collectNotices(
  model: RepoModel,
  calls: { unmatched: number; ambiguous: number },
): Notice[] {
  const distinct = new Map<string, Diagnostic['code']>();
  for (const d of model.diagnostics) {
    const at = d.location;
    distinct.set(JSON.stringify([d.code, at?.file, at?.line, at?.column, d.message]), d.code);
  }
  const counts = new Map<NoticeCode, number>([
    ['unmatched_call', calls.unmatched],
    ['ambiguous_call', calls.ambiguous],
  ]);
  for (const code of distinct.values()) counts.set(code, (counts.get(code) ?? 0) + 1);
  const limits = sortedUnique(
    model.diagnostics.filter(isRepositoryLimit).map((d) => d.message.replace(/\.$/, '')),
  );
  return CODES.flatMap((code) => {
    const count = counts.get(code) ?? 0;
    if (count === 0) return [];
    return [{ code, count, ...(code === 'file_limit' && limits.length > 0 ? { limits } : {}) }];
  });
}

/** Sentences for everything the repository nodes recorded, most important first. */
export function describeNotices(graph: DependencyGraph): string[] {
  const totals = new Map<NoticeCode, { count: number; repos: string[] }>();
  const limits: string[] = [];
  for (const node of graph.nodes) {
    const notices = node.kind === 'repository' ? node.meta?.notices : undefined;
    if (!Array.isArray(notices)) continue;
    for (const { code, count, limits: own } of notices as Notice[]) {
      const repo = node.repoKey ?? node.label;
      if (own) {
        limits.push(...own.map((limit) => `${repo}: ${limit}`));
        // Only files that were skipped on their own are left for the general sentence.
        if (own.length >= count) continue;
      }
      const total = totals.get(code) ?? { count: 0, repos: [] };
      total.count += count;
      total.repos.push(repo);
      totals.set(code, total);
    }
  }
  const sentences = CODES.flatMap((code) => {
    const total = totals.get(code);
    return total ? [WORDING[code](total.count, sortedUnique(total.repos))] : [];
  });
  return [...sortedUnique(limits), ...sentences];
}
