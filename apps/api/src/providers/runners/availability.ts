import { getConfig } from '../../config/env';
import type { IRepository } from '../../db/models';

/**
 * Can checks be executed for this repository right now? The answer is stored with every check that
 * does not run and shown next to the repository, so a "no" says what somebody has to change.
 */

export type RunnerAvailability =
  | { available: true; kind: 'github_actions' | 'local' }
  /** The reason is shown to people and says what to change. */
  | { available: false; reason: string };

export const localRunnerDisabled = (fullName: string) =>
  `The local runner is switched off, so the checks of ${fullName} were not run. Set ALLOW_LOCAL_RUNNER=true on the API to allow it. It is not a sandbox: it runs the commands of the repository on this machine with your rights.`;

export const noGithubToken = (fullName: string) =>
  `No GitHub token is available, so the workflow that runs the checks of ${fullName} cannot be started. Connect GitHub under Settings → Integrations.`;

export function runnerAvailability(
  repository: Pick<IRepository, 'provider' | 'fullName' | 'runner'>,
  context: { hasToken: boolean; fromFork: boolean },
): RunnerAvailability {
  const { provider, fullName, runner } = repository;
  const no = (reason: string): RunnerAvailability => ({ available: false, reason });

  // First, because nothing that somebody could switch on changes it.
  if (context.fromFork) {
    return no(
      `The pull request comes from a fork. Its code is not executed, because anyone can open one. To run the checks, push the commits to a branch of ${fullName} after reviewing them.`,
    );
  }
  const expected = provider === 'local' ? 'local' : 'github_actions';
  if (runner.mode !== expected) {
    return no(
      runner.mode === 'none'
        ? `No runner is set up for ${fullName}. Connect the repository again to use the usual one.`
        : `The runner of ${fullName} does not match where the repository is. Connect the repository again to correct it.`,
    );
  }
  if (expected === 'local') {
    return getConfig().ALLOW_LOCAL_RUNNER
      ? { available: true, kind: 'local' }
      : no(localRunnerDisabled(fullName));
  }
  return context.hasToken
    ? { available: true, kind: 'github_actions' }
    : no(noGithubToken(fullName));
}
