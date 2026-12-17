import type { ProjectDTO, RepositoryDTO } from '@bifrost/shared';
import type { ExampleStep } from '@/data/live/example';

/**
 * The way from an empty organisation to its first decision. Where somebody stands on it is worked
 * out from what is there and never remembered, so it is right after a reload, in a second tab and
 * for the next person.
 */

export const STEPS = ['project', 'repositories', 'analysis', 'decision'] as const;
export type StepKey = (typeof STEPS)[number];

/** The decisions are about what happens between repositories, and one alone has no other side. */
export const ENOUGH_REPOSITORIES = 2;

/** What each step of the example set-up is called, and which of the four steps it belongs to. */
export const EXAMPLE_WORK: Record<ExampleStep, { step: StepKey; doing: string; was: string }> = {
  project: { step: 'project', doing: 'Creating the project', was: 'creating the project' },
  repositories: {
    step: 'repositories',
    doing: 'Connecting both repositories',
    was: 'connecting the repositories',
  },
  reading: {
    step: 'repositories',
    doing: 'Reading both, and what one uses of the other',
    was: 'reading the repositories',
  },
  analysing: {
    step: 'analysis',
    doing: 'Starting the analysis of their branches',
    was: 'starting the analyses',
  },
};

export const isRead = (r: RepositoryDTO) => r.lastSyncedAt !== null;
export const isReading = (r: RepositoryDTO) => r.lastSyncedAt === null && !r.syncError;

/** The project that is nearest to a decision. With several equal ones, the newest. */
export function nearestProject(projects: readonly ProjectDTO[]): ProjectDTO | null {
  const [nearest] = [...projects].sort(
    (a, b) => b.repositoryCount - a.repositoryCount || b.createdAt.localeCompare(a.createdAt),
  );
  return nearest ?? null;
}

export interface Standing {
  project: ProjectDTO | null;
  repositories: readonly RepositoryDTO[];
  /** Open pull requests. Each of them is being analysed for the first time. */
  analyses: number;
}

/** The step that comes next. */
export function currentStep({ project, repositories, analyses }: Standing): StepKey {
  if (!project) return 'project';
  if (analyses > 0) return 'analysis';
  return repositories.filter(isRead).length < ENOUGH_REPOSITORIES ? 'repositories' : 'analysis';
}

export function isDone(step: StepKey, { project, repositories }: Standing): boolean {
  if (step === 'project') return project !== null;
  // Analysing one repository alone is allowed. The second one is then still worth connecting.
  return step === 'repositories' && repositories.filter(isRead).length >= ENOUGH_REPOSITORIES;
}
