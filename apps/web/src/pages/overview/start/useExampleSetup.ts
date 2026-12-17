import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import type { LocalRepositoryDTO } from '@bifrost/shared';
import { useIsAdmin } from '@/components/domain/permissions';
import {
  useIsLive,
  useLocalRepositories,
  useServerMeta,
  useSetUpExample,
  useWorkspaceView,
} from '@/data/hooks';
import type { ExampleStep } from '@/data/live/example';
import { rootKey } from '@/data/source';

/**
 * The two that belong together. A server offers every repository below one folder, which can be
 * somebody's own work, and nobody asked to have all of that connected.
 */
const EXAMPLES = ['acme/customer-api', 'acme/customer-web'];
/** The set-up puts them into the project of this name, and creates it when there is none. */
export const EXAMPLE_PROJECT = 'Customer platform';

export interface ExampleRun {
  step: ExampleStep;
  /** Why it stopped at this step, or null while it goes on. */
  failure: Error | null;
}

export interface ExampleSetup {
  /** Whether this server has the example is still being asked. */
  pending: boolean;
  /** Empty when there is no example here, or when the role does not allow to set it up. */
  repositories: LocalRepositoryDTO[];
  run: ExampleRun | null;
  /** Starts, or goes on where it stopped. */
  start: () => void;
}

const useRunKey = () => [...rootKey(useWorkspaceView()), 'example-setup'];

/**
 * How far the set-up is. This lives beside the answers of the organisation and not in a component:
 * the work goes on while somebody looks at another page, and has to be there when they come back.
 * A reload forgets it, and what was set up until then speaks for itself.
 */
export const useExampleRun = (): ExampleRun | null =>
  useQuery<ExampleRun | null>({ queryKey: useRunKey(), queryFn: skipToken }).data ?? null;

export function useExampleSetup(): ExampleSetup {
  const view = useWorkspaceView();
  const client = useQueryClient();
  const allowed = useIsAdmin() && useIsLive();
  const meta = useServerMeta();
  const offered = allowed && meta.data?.features.localRepositories === true;
  const found = useLocalRepositories({ enabled: offered });
  const { mutateAsync } = useSetUpExample();

  const key = useRunKey();
  const run = useExampleRun();
  const say = (next: ExampleRun | null) => client.setQueryData<ExampleRun | null>(key, next);

  const examples = EXAMPLES.flatMap((name) => found.data?.find((r) => r.fullName === name) ?? []);
  const repositories = examples.length === EXAMPLES.length ? examples : [];

  const start = () => {
    const before = client.getQueryData<ExampleRun | null>(key);
    if (before && !before.failure) return;
    let step: ExampleStep = 'project';
    say({ step, failure: null });
    mutateAsync({
      repositories,
      onStep: (next) => {
        step = next;
        say({ step, failure: null });
        // Each step leaves something behind that the page can show already.
        void client.invalidateQueries({ queryKey: rootKey(view) });
      },
    }).then(
      () => say(null),
      (failure: Error) => say({ step, failure }),
    );
  };

  return {
    pending: allowed && (meta.isPending || (offered && found.isPending)),
    repositories,
    run,
    start,
  };
}
