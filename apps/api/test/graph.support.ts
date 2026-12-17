import type { FileMap } from '@bifrost/engine';
import { DependencyEdge, GraphNode, Project, Repository } from '../src/db/models';
import { createProjectFixture, createRepositoryFixture, loginAs } from './helpers';
import { connectGitHub } from './projects.support';
import { fakes } from './setup';

/** Shared by the tests of the dependency graph: a project with repositories that can be read. */

export const configFile = (
  components: Array<{ id: string } & Record<string, unknown>>,
  rest: Record<string, unknown> = {},
) =>
  JSON.stringify({
    components: components.map((component) => ({
      name: component.id,
      kind: 'backend',
      paths: ['src/**'],
      ...component,
    })),
    ...rest,
  });

/** An API with one endpoint, and a web page that reads it. */
export const API_FILES: FileMap = {
  'bifrost.config.json': configFile([{ id: 'api', name: 'Public API', criticality: 'high' }]),
  'src/app.ts': [
    "import express from 'express';",
    'export const app = express();',
    "app.get('/api/users', (_req, res) => {",
    "  res.json({ id: 1, name: 'Ada' });",
    '});',
    '',
  ].join('\n'),
};
export const WEB_FILES: FileMap = {
  'bifrost.config.json': configFile([{ id: 'web', kind: 'frontend' }]),
  'src/users.ts': [
    'export async function loadUser(): Promise<string> {',
    "  const response = await fetch('/api/users');",
    '  const user = (await response.json()) as { id: number; name: string };',
    '  return user.name;',
    '}',
    '',
  ].join('\n'),
};
export const CONSUMES = 'module:acme/web:src/users.ts|consumes|endpoint:acme/api:GET /api/users';

export async function createWorkspace() {
  const owner = await loginAs('owner');
  await connectGitHub(owner);
  const project = await createProjectFixture(owner);
  const ref = { organizationId: owner.organizationId, projectId: project._id };

  /** Connects a repository whose branch `main` points to a commit with these files. */
  async function connect(fullName: string, files: FileMap, sha = `${fullName}@1`) {
    const repository = await createRepositoryFixture(owner, project._id, { fullName });
    fakes.githubSource.addCommit(fullName, sha, files, ['main']);
    return repository;
  }
  return {
    owner,
    project,
    projectId: String(project._id),
    ref,
    connect,
    push: (repoKey: string, files: FileMap, sha: string) =>
      fakes.githubSource.addCommit(repoKey, sha, files, ['main']),
    storedProject: () => Project.findById(project._id).lean().orFail(),
    repositoryByKey: (repoKey: string) =>
      Repository.findOne({ ...ref, repoKey })
        .lean()
        .orFail(),
    generations: async () => {
      const [nodes, edges] = await Promise.all([
        GraphNode.distinct('generation', ref),
        DependencyEdge.distinct('generation', ref),
      ]);
      return [...new Set([...nodes, ...edges])];
    },
    nodeIds: async () => (await GraphNode.find(ref).lean()).map((row) => row.nodeId).sort(),
    edgeIds: async () => (await DependencyEdge.find(ref).lean()).map((row) => row.edgeId).sort(),
  };
}
