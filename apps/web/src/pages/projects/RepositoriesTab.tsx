import { useState, type ReactNode } from 'react';
import { toast } from 'sonner';
import type { RepositoryDTO } from '@bifrost/shared';
import { useHasRole, useIsAdmin } from '@/components/domain/permissions';
import {
  Badge,
  Button,
  Code,
  ConfirmDialog,
  DropdownMenu,
  DropdownMenuItem,
  ErrorState,
  IconButton,
  Skeleton,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
  type Tone,
} from '@/components/ui';
import {
  CircleAlert,
  CircleCheck,
  CircleDashed,
  EllipsisVertical,
  Plus,
  RotateCw,
  Unlink,
} from 'lucide-react';
import {
  isBeingRead,
  useDisconnectRepository,
  useIsLive,
  useProjectGraph,
  useRepositories,
} from '@/data/hooks';
import { formatRelativeTime, shortSha } from '@/lib/format';
import { NoGraph } from './graph/NoGraph';
import { useReadAgain } from './useReadAgain';

type Look = { label: string; tone: Tone; dashed?: boolean; icon: ReactNode };
const good = <CircleCheck aria-hidden />;
const bad = <CircleAlert aria-hidden />;
const absent = <CircleDashed aria-hidden />;

const CONFIG: Record<RepositoryDTO['configStatus'], Look> = {
  valid: { label: 'Valid', tone: 'success', icon: good },
  missing: { label: 'Missing', tone: 'warning', icon: bad },
  invalid: { label: 'Invalid', tone: 'danger', icon: bad },
  unknown: { label: 'Not checked', tone: 'neutral', dashed: true, icon: absent },
};
const WEBHOOK: Record<RepositoryDTO['webhookStatus'], Look> = {
  active: { label: 'Active', tone: 'success', icon: good },
  missing: { label: 'Missing', tone: 'warning', icon: bad },
  error: { label: 'Failing', tone: 'danger', icon: bad },
  not_applicable: { label: 'Not needed', tone: 'neutral', icon: absent },
};
const RUNNER: Record<RepositoryDTO['runnerStatus'], Look> = {
  github_actions: { label: 'GitHub Actions', tone: 'neutral', icon: good },
  local: { label: 'Local', tone: 'neutral', icon: good },
  not_configured: { label: 'None', tone: 'neutral', dashed: true, icon: absent },
};

const StateBadge = ({ look }: { look: Look }) => (
  <Badge tone={look.tone} dashed={look.dashed} icon={look.icon}>
    {look.label}
  </Badge>
);

interface RepositoriesTabProps {
  projectId: string;
  /** Opens the dialog that connects a repository. */
  onConnect: () => void;
}

export function RepositoriesTab({ projectId, onConnect }: RepositoriesTabProps) {
  const isLive = useIsLive();
  const isAdmin = useIsAdmin();
  const repositories = useRepositories(projectId);
  const graph = useProjectGraph(projectId);
  if (repositories.isError)
    return (
      <ErrorState
        title="Could not load the repositories"
        error={repositories.error}
        onRetry={repositories.refetch}
      />
    );
  if (!repositories.data)
    return (
      <div aria-busy>
        <Skeleton className="h-48 rounded-lg" />
      </div>
    );
  if (repositories.data.length === 0)
    return (
      <NoGraph projectId={projectId} repositories={[]} limitations={[]} onConnect={onConnect} />
    );
  return (
    <>
      {isLive && isAdmin && (
        <div className="mb-4 flex justify-end">
          <Button variant="primary" size="sm" icon={<Plus aria-hidden />} onClick={onConnect}>
            Connect a repository
          </Button>
        </div>
      )}
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <Table label="Repositories in this project">
          <THead>
            <tr>
              <TH>Repository</TH>
              <TH>bifrost.config.json</TH>
              <TH>Webhook</TH>
              <TH>Runner</TH>
              <TH align="right">Components</TH>
              <TH>Graph built from</TH>
              <TH>Last synced</TH>
              {isLive && (
                <TH>
                  <span className="sr-only">Actions</span>
                </TH>
              )}
            </tr>
          </THead>
          <TBody>
            {repositories.data.map((repo) => {
              const sha = graph.data?.snapshots[repo.repoKey];
              return (
                <TR key={repo.id}>
                  <TD className="min-w-56">
                    <span className="block font-medium text-ink">{repo.fullName}</span>
                    <span className="text-[0.8125rem] text-ink-muted">
                      {repo.provider === 'github' ? 'GitHub' : 'Local'}, default branch{' '}
                      <span className="font-mono text-xs">{repo.defaultBranch}</span>
                    </span>
                    {problemsOf(repo).map((issue) => (
                      <span
                        key={issue}
                        className="mt-1 block max-w-[46ch] text-[0.8125rem] leading-5 text-warning-fg"
                      >
                        {issue}
                      </span>
                    ))}
                  </TD>
                  <TD>
                    <StateBadge look={CONFIG[repo.configStatus]} />
                  </TD>
                  <TD>
                    <StateBadge look={WEBHOOK[repo.webhookStatus]} />
                  </TD>
                  <TD>
                    <StateBadge look={RUNNER[repo.runnerStatus]} />
                  </TD>
                  <TD numeric>{repo.componentCount}</TD>
                  <TD>{sha ? <Code>{shortSha(sha)}</Code> : 'No snapshot'}</TD>
                  <TD className="whitespace-nowrap">
                    {isBeingRead(repo) ? 'Being read now' : formatRelativeTime(repo.lastSyncedAt)}
                  </TD>
                  {isLive && (
                    <TD align="right">
                      <Actions repository={repo} />
                    </TD>
                  )}
                </TR>
              );
            })}
          </TBody>
        </Table>
      </div>
      <p className="mt-4 max-w-[78ch] text-[0.8125rem] leading-5 text-ink-muted">
        {!isLive && 'These repositories belong to the sample. '}A repository without a runner gets
        static checks only, so its tests show as not run, never as passed.
      </p>
    </>
  );
}

/** Everything that has to be repaired, each with its reason. */
const problemsOf = ({ configIssues, syncError, webhookError, runnerNote }: RepositoryDTO) =>
  [...configIssues, syncError, webhookError, runnerNote].filter((text) => typeof text === 'string');

function Actions({ repository }: { repository: RepositoryDTO }) {
  const { id, projectId, fullName } = repository;
  const again = useReadAgain(projectId);
  const disconnect = useDisconnectRepository();
  const canRead = useHasRole('developer');
  const isAdmin = useIsAdmin();
  const [asking, setAsking] = useState(false);
  if (!canRead) return null;
  return (
    <>
      <DropdownMenu
        trigger={
          <IconButton label={`Actions for ${fullName}`} size="sm" loading={again.isPending}>
            <EllipsisVertical aria-hidden />
          </IconButton>
        }
      >
        <DropdownMenuItem icon={<RotateCw aria-hidden />} onSelect={() => again.read(repository)}>
          Read again
        </DropdownMenuItem>
        {isAdmin && (
          <DropdownMenuItem
            tone="danger"
            icon={<Unlink aria-hidden />}
            onSelect={() => setAsking(true)}
          >
            Disconnect
          </DropdownMenuItem>
        )}
      </DropdownMenu>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={`Disconnect ${fullName}?`}
        description="Its components leave the map and its open pull requests are closed here. Past reports and releases stay. The repository itself is not changed, except that the webhook is removed."
        confirmLabel="Disconnect repository"
        onConfirm={async () => {
          await disconnect.mutateAsync({ projectId, repositoryId: id });
          toast.success(`${fullName} is disconnected`);
        }}
      />
    </>
  );
}
