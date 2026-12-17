import { nodeId, type BifrostRepoConfig, type PlannedCheck } from '@bifrost/shared';
import { plural, sortedUnique } from '../checks/common';
import type { EndpointInfo, RepoModel } from '../types';
import { routePathsMatch } from '../util/paths';
import type { AffectedScope } from './scope';

/** Plans the HTTP smoke test against a preview deployment. */

export interface PreviewContext {
  repo: RepoModel;
  config: BifrostRepoConfig;
  /** Affected component node ids of the PR repository. */
  componentIds: readonly string[];
  /** Opening sentence of the reason: what in this repository is affected. */
  why: string;
  scope: AffectedScope;
}

export function previewCheck(ctx: PreviewContext): PlannedCheck | null {
  const { repo, config, why } = ctx;
  const { routes } = config.preview;
  // Without routes there is nothing to request, and an empty check must not count as a pass.
  if (routes.length === 0) return null;
  const endpoints = repo.endpoints.filter((e) =>
    routes.some(
      (r) => (e.method === 'ALL' || e.method === r.method) && routePathsMatch(r.path, e.path),
    ),
  );
  return {
    checkId: `preview:${repo.repoKey}`,
    category: 'preview',
    name: 'Preview smoke test',
    executor: 'preview',
    repoKey: repo.repoKey,
    required: routes.some((r) => r.required),
    reason: `${why} A preview deployment is available, so ${plural(routes.length, 'declared route')} can be requested from the running application.`,
    targetNodeIds: previewTargets(ctx, endpoints),
    previewRoutes: routes.map((r) => ({ ...r, expectJsonKeys: [...r.expectJsonKeys] })),
  };
}

/**
 * A smoke test speaks for the components that answer its requests. A route without a known endpoint
 * is taken for a page when the repository has exactly one frontend; otherwise its owner is open.
 */
function previewTargets(ctx: PreviewContext, endpoints: readonly EndpointInfo[]): string[] {
  const { repo, config, componentIds, scope } = ctx;
  const ids = endpoints.map((e) => nodeId.endpoint(repo.repoKey, e.method, e.path));
  const answering = new Set(ids.map((id) => scope.resolve(id).componentId));
  const isPage = (path: string) => !endpoints.some((e) => routePathsMatch(path, e.path));
  const frontends = config.components.filter((c) => c.kind === 'frontend');
  if (frontends.length === 1 && config.preview.routes.some((r) => isPage(r.path)))
    answering.add(nodeId.component(repo.repoKey, frontends[0]!.id));
  const targets = [...componentIds.filter((id) => answering.has(id)), ...ids];
  return targets.length > 0 ? sortedUnique(targets) : [nodeId.repository(repo.repoKey)];
}
