import { toast } from 'sonner';
import { Link } from 'react-router';
import type { ComponentDTO, Criticality, ProjectDTO } from '@bifrost/shared';
import { RoleNote, useIsAdmin } from '@/components/domain/permissions';
import {
  Code,
  DECISION_LOOK,
  EmptyState,
  ErrorState,
  Select,
  Skeleton,
  Table,
  TBody,
  TD,
  TH,
  THead,
  TR,
} from '@/components/ui';
import {
  useComponents,
  useDecisionInputs,
  useFreshDecisionInputs,
  useUpdateComponent,
} from '@/data/hooks';
import { formatScore, humanize } from '@/lib/format';
import { previewCriticality, reaching, type CriticalityEffect } from './policy/openPulls';

const CRITICALITIES: Array<{ value: Criticality; label: string }> = [
  { value: 'low', label: 'Low' },
  { value: 'medium', label: 'Medium' },
  { value: 'high', label: 'High' },
  { value: 'critical', label: 'Critical' },
];

/** "#312 goes from 84 to 79 and becomes Ready." Null when the effect could not be worked out. */
function describe(effects: CriticalityEffect[] | null): string {
  if (!effects) return 'Open pull requests are assessed again.';
  if (effects.length === 0) return 'No open pull request changes score.';
  return effects
    .map(({ number, score, decision }) => {
      const moved = `#${number} goes from ${formatScore(score[0])} to ${formatScore(score[1])}`;
      return decision[0] === decision[1]
        ? `${moved}.`
        : `${moved} and becomes ${DECISION_LOOK[decision[1]].label}.`;
    })
    .join(' ');
}

export function ComponentsTab({ project }: { project: ProjectDTO }) {
  const components = useComponents(project.id);
  const pulls = useDecisionInputs(project.id);
  const freshInputs = useFreshDecisionInputs();
  const update = useUpdateComponent();
  const isAdmin = useIsAdmin();

  const setCriticality = async (
    component: ComponentDTO,
    criticality: Criticality,
    undo = false,
  ) => {
    // Only the message needs this, so the change goes ahead without it.
    const effects = await freshInputs(project.id).then(
      ({ policy, inputs }) => previewCriticality(inputs, policy, component.nodeId, criticality),
      () => null,
    );
    update.mutate(
      { projectId: project.id, id: component.id, patch: { criticality } },
      {
        onSuccess: () =>
          toast.success(`${component.name} is now ${criticality}`, {
            description: describe(effects),
            ...(undo
              ? {}
              : {
                  action: {
                    label: 'Undo',
                    onClick: () => void setCriticality(component, component.criticality, true),
                  },
                }),
          }),
        onError: (error) =>
          toast.error('Criticality was not changed', { description: error.message }),
      },
    );
  };

  if (components.isError)
    return (
      <ErrorState
        title="Could not load the components"
        error={components.error}
        onRetry={components.refetch}
      />
    );
  if (!components.data)
    return (
      <div aria-busy>
        <Skeleton className="h-64 rounded-lg" />
      </div>
    );
  if (components.data.length === 0)
    return (
      <EmptyState
        className="rounded-lg border border-dashed border-(--ui-control-line)"
        title="No components yet"
        description="Components are read from the bifrost.config.json of each connected repository. This project has no repository."
      />
    );
  return (
    <>
      <p className="mb-4 max-w-[78ch] text-ink-4">
        Criticality feeds the dependency factor. A change that reaches a critical component scores
        higher than the same change to a low one, and open pull requests are assessed again as soon
        as you change it.
      </p>
      {!isAdmin && <RoleNote what="Changing criticality" className="mb-4" />}
      <div className="overflow-hidden rounded-lg border border-line bg-surface">
        <Table label="Components in this project">
          <THead>
            <tr>
              <TH>Component</TH>
              <TH>Criticality</TH>
              <TH>Open pull requests that reach it</TH>
              <TH>Kind</TH>
              <TH>Paths</TH>
            </tr>
          </THead>
          <TBody>
            {components.data.map((c) => {
              const open = reaching(pulls.data ?? [], c.nodeId);
              return (
                <TR key={c.id}>
                  <TD className="min-w-40">
                    <span className="block font-medium text-ink">{c.name}</span>
                    <span className="text-[0.8125rem] text-ink-muted">{c.repoKey}</span>
                  </TD>
                  <TD>
                    <Select
                      size="sm"
                      className="w-28"
                      aria-label={`Criticality of ${c.name}`}
                      options={CRITICALITIES}
                      value={c.criticality}
                      disabled={!isAdmin || update.isPending}
                      onValueChange={(next) => void setCriticality(c, next)}
                    />
                  </TD>
                  <TD>
                    {open.length === 0 ? (
                      <span className="text-ink-muted">None</span>
                    ) : (
                      <span className="flex flex-wrap gap-x-3 gap-y-1">
                        {open.map((p) => (
                          <Link
                            key={p.pullRequestId}
                            to={`/app/pull-requests/${p.pullRequestId}`}
                            title={p.title}
                            className="nums py-0.5 font-medium text-accent-fg underline-offset-4 hover:underline"
                          >
                            #{p.number}
                          </Link>
                        ))}
                      </span>
                    )}
                  </TD>
                  <TD>{humanize(c.kind)}</TD>
                  <TD className="min-w-44">
                    <span className="flex flex-wrap gap-1">
                      {c.paths.map((path) => (
                        <Code key={path}>{path}</Code>
                      ))}
                    </span>
                    <span className="mt-1 block text-xs text-ink-muted">
                      {c.source === 'config' ? 'From bifrost.config.json' : 'Edited in Bifröst'}
                    </span>
                  </TD>
                </TR>
              );
            })}
          </TBody>
        </Table>
      </div>
    </>
  );
}
