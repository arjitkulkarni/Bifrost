import type { DependencyGraph, ProjectGraphDTO, RepositoryDTO } from '@bifrost/shared';
import { pluralize } from '@/lib/format';
import { repoName } from '../../projects/graph/parts';

/**
 * What lies between the repositories of a project, which is the reason for connecting more than
 * one. A change leaves its repository in two ways: over something another one uses, such as an
 * endpoint, and over a collection that several of them read or write.
 */

export interface Use {
  /** Keys of the repository that uses something, and of the one that offers it. */
  from: string;
  to: string;
  /** Ids of the parts on either side. */
  users: Set<string>;
  used: Set<string>;
  /** Everything that is used is an endpoint. */
  calls: boolean;
}

export interface Shared {
  id: string;
  name: string;
  repoKeys: Set<string>;
  users: Set<string>;
}

export interface Links {
  /** The pair with the most in common first. */
  uses: Use[];
  shared: Shared[];
}

export function linksBetween({ nodes, edges }: DependencyGraph): Links {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const uses = new Map<string, Use>();
  const shared = new Map<string, Shared>();
  for (const edge of edges) {
    if (edge.kind === 'contains') continue;
    const [from, to] = [byId.get(edge.from), byId.get(edge.to)];
    if (!from?.repoKey || !to) continue;
    if (to.kind === 'collection') {
      const entry = shared.get(to.id) ?? {
        id: to.id,
        name: to.label,
        repoKeys: new Set<string>(),
        users: new Set<string>(),
      };
      entry.repoKeys.add(from.repoKey);
      entry.users.add(from.id);
      shared.set(to.id, entry);
    } else if (to.repoKey && to.repoKey !== from.repoKey) {
      const key = `${from.repoKey} ${to.repoKey}`;
      const use = uses.get(key) ?? {
        from: from.repoKey,
        to: to.repoKey,
        users: new Set<string>(),
        used: new Set<string>(),
        calls: true,
      };
      use.users.add(from.id);
      use.used.add(to.id);
      use.calls &&= to.kind === 'endpoint';
      uses.set(key, use);
    }
  }
  return {
    uses: [...uses.values()].sort((a, b) => b.used.size - a.used.size),
    shared: [...shared.values()].filter((s) => s.repoKeys.size > 1),
  };
}

/** The keys of the repositories that have something to do with another one. */
export const linkedKeys = ({ uses, shared }: Links): Set<string> =>
  new Set([...uses.flatMap((u) => [u.from, u.to]), ...shared.flatMap((s) => [...s.repoKeys])]);

const list = (words: string[]) => new Intl.ListFormat('en').format(words);
const named = (repositories: readonly RepositoryDTO[]) =>
  list(repositories.map((r) => repoName(r.fullName)));

/**
 * Whether this graph was built with the repository in it. A repository counts as read a moment
 * before the graph with it arrives here, and until then the old graph knows nothing about it.
 */
export const isMapped = (r: RepositoryDTO, project: ProjectGraphDTO | undefined): boolean =>
  r.repoKey in (project?.snapshots ?? {});

/** One or two sentences under the picture of the shores: where they stand, and what was found. */
export function sayWhatWasFound(
  repositories: readonly RepositoryDTO[],
  project: ProjectGraphDTO | undefined,
): string {
  if (repositories.length === 0)
    return 'Two repositories that belong together, and nothing yet that shows how.';
  const reading = repositories.filter((r) => r.lastSyncedAt === null && !r.syncError);
  if (reading.length > 0)
    return `${named(reading)} ${reading.length === 1 ? 'is' : 'are'} being read.`;
  const failed = repositories.filter((r) => r.lastSyncedAt === null);
  if (failed.length > 0) return `${named(failed)} could not be read, so nothing is known about it.`;
  if (repositories.length === 1)
    return `${named(repositories)} is read. What uses it, or what it uses, is still missing.`;
  if (!project || !repositories.every((r) => isMapped(r, project)))
    return `${named(repositories)} are read.`;

  const { uses, shared } = linksBetween(project.graph);
  const [use] = uses;
  if (use) {
    const what = pluralize(use.used.size, use.calls ? 'endpoint' : 'part');
    return `${repoName(use.from)} ${use.calls ? 'calls' : 'uses'} ${what} of ${repoName(use.to)}. A change there can break it.`;
  }
  const [collection] = shared;
  if (collection)
    return `${list([...collection.repoKeys].map(repoName))} share the collection ${collection.name}. A change to its shape reaches all of them.`;
  return `${named(repositories)} are read, but neither was found to use anything of the other. A change can then only be followed inside of its own repository.`;
}
