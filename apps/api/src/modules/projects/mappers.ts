import type { ComponentDTO, Decision, ProjectDTO, RepositoryDTO } from '@bifrost/shared';
import type { IComponent, IProject, IRepository } from '../../db/models';
import { iso } from '../../lib/validation';
import type { RunnerAvailability } from '../../providers/runners/availability';

export interface ProjectFacts {
  repositories: number;
  components: number;
  openPullRequests: number;
  lastDecision: Decision | null;
}

export function toProjectDTO(project: IProject, facts: ProjectFacts): ProjectDTO {
  return {
    id: String(project._id),
    name: project.name,
    slug: project.slug,
    description: project.description,
    policy: project.policy,
    repositoryCount: facts.repositories,
    componentCount: facts.components,
    openPullRequests: facts.openPullRequests,
    lastDecision: facts.lastDecision,
    createdAt: project.createdAt.toISOString(),
    updatedAt: project.updatedAt.toISOString(),
  };
}

export function toRepositoryDTO(
  repository: IRepository,
  facts: { components: number; runner: RunnerAvailability },
): RepositoryDTO {
  const { webhook, config } = repository;
  return {
    id: String(repository._id),
    projectId: String(repository.projectId),
    provider: repository.provider,
    repoKey: repository.repoKey,
    fullName: repository.fullName,
    defaultBranch: repository.defaultBranch,
    htmlUrl: repository.htmlUrl,
    configStatus: config.status,
    configIssues: config.issues,
    webhookStatus: webhook.status,
    runnerStatus: facts.runner.available ? facts.runner.kind : 'not_configured',
    componentCount: facts.components,
    lastSyncedAt: iso(repository.lastSyncedAt),
    createdAt: repository.createdAt.toISOString(),
    webhookError: webhook.lastError,
    runnerNote: facts.runner.available ? null : facts.runner.reason,
    syncError: repository.lastSyncError,
  };
}

export function toComponentDTO(component: IComponent): ComponentDTO {
  return {
    id: String(component._id),
    projectId: String(component.projectId),
    repositoryId: String(component.repositoryId),
    repoKey: component.repoKey,
    componentKey: component.componentKey,
    nodeId: component.nodeId,
    name: component.name,
    kind: component.kind,
    paths: component.paths,
    criticality: component.criticality,
    source: component.source,
  };
}
