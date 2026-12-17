import { providers } from '../../context';
import type { IPullRequest } from '../../db/models';
import { getVercelAccess } from '../integrations/access';
import { reasonOf, sentence } from './failures';

/**
 * Names of the variables that are set in the environments of the deployed application. Only names
 * are asked for. The check needs them for the repository of the pull request and for no other one.
 */

export interface EnvironmentNames {
  /** Repository → environment → names. Undefined when no provider is connected for it. */
  keys?: Record<string, Record<string, string[]>>;
  limitations: string[];
}

export async function readEnvironmentNames({
  organizationId,
  repoKey,
}: Pick<IPullRequest, 'organizationId' | 'repoKey'>): Promise<EnvironmentNames> {
  const access = await getVercelAccess(organizationId);
  const projectId =
    access && Object.hasOwn(access.projects, repoKey) ? access.projects[repoKey] : undefined;
  if (!access || !projectId) return { limitations: [] };
  try {
    const keys = await providers().vercel(access.token, access.teamId).listEnvKeys(projectId);
    return { keys: { [repoKey]: keys }, limitations: [] };
  } catch (err) {
    return {
      limitations: [
        `The variable names of ${repoKey} could not be read from Vercel, so only the environments in its configuration file were compared. ${sentence(reasonOf(err))}`,
      ],
    };
  }
}
