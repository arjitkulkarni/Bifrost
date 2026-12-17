import { useEffect, useRef } from 'react';
import { ErrorState, PageHeader } from '@/components/ui';
import { useProjects, useRepositories, useServerMeta } from '@/data/hooks';
import { QueueSkeleton } from '../QueueSkeleton';
import { Stage } from '../Stage';
import type { OpenReports } from '../useOpenReports';
import { useOverviewTitle } from '../useOverviewTitle';
import { ExampleOffer, ExampleStopped } from './ExampleOffer';
import { RepositoryLine, RunLine } from './lines';
import { Shores } from './Shores';
import { Step } from './Step';
import { currentStep, EXAMPLE_WORK, isDone, nearestProject, STEPS, type StepKey } from './steps';
import { AnalyseChange, ConnectRepositories, CreateProject, ProjectLink } from './StepWork';
import { EXAMPLE_PROJECT, useExampleSetup } from './useExampleSetup';

const NONE: never[] = [];

/**
 * The overview of an organisation without a single decision: what is missing until the first one,
 * and the crossing that grows with it. With the first decision the queue takes its place.
 */
export function FirstSteps({ open }: { open: OpenReports }) {
  const { reports, total, checkedAt } = open;
  const title = useOverviewTitle();
  const projects = useProjects();
  const project = projects.data ? nearestProject(projects.data) : null;
  const connected = useRepositories(project?.id);
  const example = useExampleSetup();
  const inMemory = useServerMeta().data?.features.inMemoryDatabase === true;
  const { run } = example;
  const working = run !== null && run.failure === null;
  const list = useRef<HTMLOListElement>(null);

  // Nothing tells somebody who waits here that a colleague has created a project in the meantime.
  // The list of pull requests is looked at regularly, so the projects follow it.
  const { refetch } = projects;
  const seen = useRef(checkedAt);
  useEffect(() => {
    if (seen.current === checkedAt) return;
    seen.current = checkedAt;
    if (!project) void refetch();
  }, [checkedAt, project, refetch]);

  // The button that started it is gone. The steps it goes through are what comes next.
  const wasWorking = useRef(working);
  useEffect(() => {
    if (working && !wasWorking.current) list.current?.focus({ preventScroll: true });
    wasWorking.current = working;
  }, [working]);

  const failed = projects.isError ? projects : project && connected.isError ? connected : null;
  if (failed)
    return (
      <>
        <PageHeader title={title} />
        <ErrorState
          title="Could not load what is connected"
          error={failed.error}
          onRetry={failed.refetch}
        />
      </>
    );
  if (projects.isPending || (project && connected.isPending) || example.pending)
    return (
      <>
        <PageHeader title={title} />
        <QueueSkeleton />
      </>
    );

  const repositories = connected.data ?? NONE;
  const standing = { project, repositories, analyses: total };
  const current = working ? EXAMPLE_WORK[run.step].step : currentStep(standing);
  const doingIn = (step: StepKey) =>
    working && current === step ? EXAMPLE_WORK[run.step].doing : null;
  const done = (step: StepKey) =>
    working ? STEPS.indexOf(step) < STEPS.indexOf(current) : isDone(step, standing);

  // Who has connected something else is past the example.
  const isExample = project?.name === EXAMPLE_PROJECT;
  const isOneOfThem = (fullName: string) =>
    isExample && example.repositories.some((r) => r.fullName === fullName);
  const offered =
    example.repositories.length > 0 &&
    run === null &&
    total === 0 &&
    repositories.every((r) => isOneOfThem(r.fullName));
  const mapped = reports.find((r) => r.impact && r.impactGraph);

  return (
    <>
      <PageHeader
        title={title}
        description={
          total > 0
            ? 'The first analyses are running. Each of them ends with a decision, and the evidence for it.'
            : 'There is no decision yet. Four steps lead to the first one.'
        }
      />
      <div className="grid items-start gap-x-8 gap-y-6 lg:grid-cols-[25rem_minmax(0,1fr)] xl:grid-cols-[28rem_minmax(0,1fr)]">
        <div className="min-w-0 lg:sticky lg:top-18 lg:order-last">
          {mapped ? (
            <Stage report={mapped} />
          ) : (
            <Shores
              projectId={project?.id ?? null}
              sceneClassName="h-64 sm:h-[26rem] xl:h-[34rem]"
            />
          )}
        </div>
        <div className="min-w-0 space-y-5">
          <ExampleStopped example={example} />
          {offered && <ExampleOffer example={example} resumes={isExample} />}
          <ol
            ref={list}
            tabIndex={-1}
            aria-label="Steps to the first decision"
            className="divide-y divide-line overflow-hidden rounded-xl border border-line bg-surface outline-none"
          >
            <Step
              number={1}
              title="Create a project"
              state={done('project') ? 'done' : 'current'}
              doing={doingIn('project')}
              result={
                project && <ProjectLink project={project} total={projects.data?.length ?? 1} />
              }
            >
              <CreateProject />
            </Step>
            <Step
              number={2}
              title="Connect two repositories that belong together"
              state={
                done('repositories') ? 'done' : current === 'repositories' ? 'current' : 'later'
              }
              doing={doingIn('repositories')}
              result={
                repositories.length > 0 && (
                  <ul className="space-y-1.5">
                    {repositories.map((r) => (
                      <RepositoryLine key={r.id} repository={r} />
                    ))}
                  </ul>
                )
              }
            >
              <ConnectRepositories projectId={project?.id ?? null} repositories={repositories} />
            </Step>
            <Step
              number={3}
              title="Analyse a change"
              state={current === 'analysis' ? 'current' : 'later'}
              doing={doingIn('analysis')}
              busy={reports.some((r) => !r.progress?.stalled)}
              result={
                reports.length > 0 && (
                  <ul className="space-y-4">
                    {reports.map((report) => (
                      <RunLine key={report.pullRequest.id} report={report} />
                    ))}
                  </ul>
                )
              }
            >
              {total === 0 && (
                <AnalyseChange
                  projectId={project?.id}
                  // The set-up gets there by itself.
                  repositories={working ? NONE : repositories}
                  primary={current === 'analysis'}
                />
              )}
            </Step>
            <Step number={4} title="Read the decision" state="later">
              Ready, ready with warnings, incomplete or blocked, each with the evidence behind it.
            </Step>
          </ol>
          {inMemory && (
            <p className="px-1 text-[0.8125rem] leading-5 text-ink-muted">
              This server keeps its data in memory. Accounts, projects and decisions are gone when
              it restarts.
            </p>
          )}
        </div>
      </div>
    </>
  );
}
