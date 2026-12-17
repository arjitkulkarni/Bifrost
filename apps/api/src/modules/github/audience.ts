import { Repository, type IPullRequest, type IRepository } from '../../db/models';
import { logger } from '../../lib/logger';
import type { GitHubGateway } from '../../providers/types';
import { contractDetails } from '../ai/explain/details';
import { code, shortList } from '../ai/explain/words';
import type { EvidenceFact, ExplanationFacts } from '../ai/facts';

/**
 * Who can read what is published.
 *
 * A comment on a public pull request is public, and the other repositories of the project may not
 * be. The name of a private repository, its files and the fields it reads are nobody else's
 * business, so they are left out there. The report names them, because it asks for an account.
 */

export type RepositoryFacts = Pick<
  IRepository,
  '_id' | 'provider' | 'repoKey' | 'fullName' | 'owner' | 'name' | 'htmlUrl'
>;

export const repositoriesOf = ({
  organizationId,
  projectId,
}: Pick<IPullRequest, 'organizationId' | 'projectId'>): Promise<RepositoryFacts[]> =>
  Repository.find({ organizationId, projectId })
    .select('provider repoKey fullName owner name htmlUrl')
    .lean<RepositoryFacts[]>()
    .exec();

/**
 * Other repositories that occur in `material` and that readers of the pull request may not know.
 * Whatever GitHub does not confirm as public counts as private.
 */
export async function hiddenRepositories(
  gateway: GitHubGateway,
  repository: RepositoryFacts,
  all: readonly RepositoryFacts[],
  material: unknown,
): Promise<string[]> {
  const text = JSON.stringify(material);
  const mentioned = all.filter((r) => !r._id.equals(repository._id) && mentions(text, r.repoKey));
  if (mentioned.length === 0 || (await isPrivate(gateway, repository)) === true) return [];
  const checked = await Promise.all(
    mentioned.map(async (other) =>
      other.provider === 'github' && (await isPrivate(gateway, other)) === false
        ? []
        : [other.repoKey],
    ),
  );
  return checked.flat();
}

/** Null when GitHub does not say. */
async function isPrivate(
  gateway: GitHubGateway,
  { owner, name }: RepositoryFacts,
): Promise<boolean | null> {
  try {
    return (await gateway.getRepository(owner, name)).private;
  } catch {
    logger.warn({ repository: `${owner}/${name}` }, 'visibility unknown, names are left out');
    return null;
  }
}

const mentions = (text: string, repoKey: string): boolean =>
  text.toLowerCase().includes(repoKey.toLowerCase());

/** The parts of a result that are put into words. Related nodes are only looked up, never shown. */
export const textsOf = ({ evidence, limitations, assessment }: ExplanationFacts): unknown[] => [
  ...evidence.map(shownOf),
  ...limitations,
  ...assessment.impactCoverage.uncoveredComponents,
];

const shownOf = ({ relatedNodeIds: _lookedUp, ...shown }: EvidenceFact) => shown;

const ELSEWHERE = 'component:elsewhere';

/** The same facts for readers who may not know these repositories. Ids, results and counts stay. */
export function withoutRepositories(
  facts: ExplanationFacts,
  hidden: readonly string[],
): ExplanationFacts {
  if (hidden.length === 0) return facts;
  const isAbout = (value: unknown): boolean => {
    const text = JSON.stringify(value);
    return hidden.some((repoKey) => mentions(text, repoKey));
  };
  const { assessment } = facts;
  const uncovered = assessment.impactCoverage.uncoveredComponents;
  return {
    ...facts,
    assessment: {
      ...assessment,
      impactCoverage: {
        ...assessment.impactCoverage,
        uncoveredComponents: [...new Set(uncovered.map((id) => (isAbout(id) ? ELSEWHERE : id)))],
      },
    },
    evidence: facts.evidence.map((item) =>
      isAbout(shownOf(item)) ? anonymous(item, isAbout) : item,
    ),
    components: [
      ...facts.components.filter((component) => !isAbout(component)),
      { nodeId: ELSEWHERE, name: 'code in another repository', kind: null, repoKey: '' },
    ],
    limitations: [
      ...new Set(
        facts.limitations.map((text) =>
          isAbout(text)
            ? 'Something in another repository of this project could not be read. The report says what'
            : text,
        ),
      ),
    ],
  };
}

const TITLE: Record<EvidenceFact['status'], string> = {
  failed: 'This change and another repository of this project do not fit together',
  warning: 'This change and another repository of this project may not fit together',
  unknown: 'Something in another repository of this project could not be checked',
  not_run: 'A check of another repository of this project did not run',
  skipped: 'A check of another repository of this project was skipped',
  passed: 'A check of another repository of this project passed',
};

const anonymous = (item: EvidenceFact, isAbout: (value: unknown) => boolean): EvidenceFact => ({
  ...item,
  title: TITLE[item.status],
  summary: `${ownPart(item, isAbout)}That repository is not public, so it is not named here. The report has its name and the lines.`,
  source: null,
  details: {},
  relatedNodeIds: [],
  reproduce: null,
});

/**
 * What the pull request itself takes away. It can be read there anyway, and without it nobody could
 * tell what to keep.
 */
function ownPart({ details }: EvidenceFact, isAbout: (value: unknown) => boolean): string {
  const { data } = contractDetails.safeParse(details);
  if (!data?.producer || isAbout(data.producer)) return '';
  if (data.change === 'removed') return `This pull request removes ${code(data.endpoint)}. `;
  const fields = data.removedFields.map((field) => code(field, 60));
  return fields.length > 0
    ? `This pull request removes ${shortList(fields, 4, 'more fields')} from the response of ${code(data.endpoint)}. `
    : `This pull request changes the response of ${code(data.endpoint)}. `;
}
