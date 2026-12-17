import { FolderGit2, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui';
import { useIsAdmin } from '@/components/domain/permissions';
import { cn } from '@/lib/cn';
import { errorMessage } from '@/lib/api';
import { EXAMPLE_WORK } from './steps';
import { useExampleRun, useExampleSetup, type ExampleSetup } from './useExampleSetup';
import { WhoCan } from './WhoCan';

/** One button that goes the whole way to the first decision, with repositories of the server. */
export function ExampleOffer({
  example,
  resumes,
}: {
  example: ExampleSetup;
  /** Some of it is there already, from an attempt that stopped or a page that was closed. */
  resumes: boolean;
}) {
  const [api, web] = example.repositories.map((r) => r.fullName);
  return (
    <section
      aria-labelledby="example"
      className="rounded-xl border border-accent-border bg-accent-tint p-4 sm:p-5"
    >
      <h2 id="example" className="text-base leading-6 font-semibold">
        {resumes ? 'Go on with the example' : 'See it work with two example repositories'}
      </h2>
      <p className="mt-1.5 text-sm leading-6 text-ink-3">
        {resumes ? (
          <>
            Part of the example is here already and stays as it is. The button adds what is missing
            and analyses the open branches.
          </>
        ) : (
          <>
            This server comes with <Name>{api}</Name> and <Name>{web}</Name>, the web app that calls
            it. One click creates a project, connects both, reads what one uses of the other and
            analyses their open branches.
          </>
        )}
      </p>
      <Button
        variant="primary"
        className="mt-4"
        icon={<FolderGit2 aria-hidden />}
        onClick={example.start}
      >
        {resumes ? 'Go on with the example repositories' : 'Use the example repositories'}
      </Button>
    </section>
  );
}

const Name = ({ children }: { children: string | undefined }) => (
  <span className="font-medium whitespace-nowrap text-ink">{children}</span>
);

/** The same on a page that has nothing else to do with the example, so it only asks when needed. */
export const StoppedExample = ({ className }: { className?: string }) =>
  useExampleRun()?.failure ? <Retry className={className} /> : null;

const Retry = ({ className }: { className?: string }) => (
  <ExampleStopped example={useExampleSetup()} className={className} />
);

/** The set-up stopped. Everything before this step is there, so going on does not repeat it. */
export function ExampleStopped({
  example,
  className,
}: {
  example: ExampleSetup;
  className?: string;
}) {
  const isAdmin = useIsAdmin();
  const { run } = example;
  if (!run?.failure) return null;
  return (
    <section
      role="alert"
      aria-labelledby="example-stopped"
      className={cn('rounded-xl border border-line-strong bg-surface p-4 sm:p-5', className)}
    >
      <h2 id="example-stopped" className="text-base leading-6 font-semibold">
        The example set-up stopped while {EXAMPLE_WORK[run.step].was}
      </h2>
      <p className="mt-1.5 text-sm leading-6 [overflow-wrap:anywhere] text-ink-3">
        {errorMessage(run.failure)}
      </p>
      <div className="mt-4">
        {isAdmin ? (
          <Button variant="primary" icon={<RotateCw aria-hidden />} onClick={example.start}>
            Go on from here
          </Button>
        ) : (
          <WhoCan what="Setting up the example" minimum="admin" />
        )}
      </div>
    </section>
  );
}
