import { useId } from 'react';
import { Link } from 'react-router';
import type { RepositoryDTO } from '@bifrost/shared';
import { Input } from '@/components/ui';

export interface VercelProjectsProps {
  /** Undefined while they load, or when they could not be loaded. */
  repositories: RepositoryDTO[] | undefined;
  projects: Record<string, string>;
  onChange: (repoKey: string, project: string) => void;
  mistakeIn: (project: string) => string | null;
}

/** One field for every connected repository, and for one that has an entry from before. */
export function VercelProjects({
  repositories,
  projects,
  onChange,
  mistakeIn,
}: VercelProjectsProps) {
  const connected = new Set(repositories?.map((r) => r.repoKey));
  const keys = [...new Set([...connected, ...Object.keys(projects)])].sort((a, b) =>
    a.localeCompare(b),
  );
  return (
    <fieldset className="min-w-0">
      <legend className="text-sm font-medium text-ink-2">Projects on Vercel</legend>
      <p className="mt-1 text-[0.8125rem] leading-5 text-ink-muted">
        {keys.length > 0 ? (
          'Enter the id or the name of the project that each repository is deployed to. Leave the others empty.'
        ) : (
          <>
            No repository is connected yet.{' '}
            <Link to="/app/projects" className="text-accent-fg underline-offset-4 hover:underline">
              Connect one in a project
            </Link>
            , then say here which Vercel project it is deployed to.
          </>
        )}
      </p>
      {keys.length > 0 && (
        <div className="mt-3 max-h-96 divide-y divide-line overflow-y-auto rounded-md border border-line bg-surface">
          {keys.map((key) => (
            <ProjectRow
              key={key}
              repoKey={key}
              gone={repositories !== undefined && !connected.has(key)}
              value={projects[key] ?? ''}
              onChange={(value) => onChange(key, value)}
              mistake={mistakeIn(projects[key] ?? '')}
            />
          ))}
        </div>
      )}
    </fieldset>
  );
}

interface ProjectRowProps {
  repoKey: string;
  /** The entry is from before and its repository is not connected any more. */
  gone: boolean;
  value: string;
  onChange: (value: string) => void;
  mistake: string | null;
}

function ProjectRow({ repoKey, gone, value, onChange, mistake }: ProjectRowProps) {
  const id = useId();
  return (
    <div className="grid items-center gap-x-5 gap-y-1.5 px-3.5 py-2.5 sm:grid-cols-2">
      <label htmlFor={id} className="min-w-0 text-sm text-ink-2 [overflow-wrap:anywhere]">
        {repoKey}
        {gone && <span className="block text-[0.8125rem] text-ink-muted">No longer connected</span>}
      </label>
      <div className="min-w-0">
        <Input
          id={id}
          value={value}
          onChange={(e) => onChange(e.target.value)}
          placeholder="Not on Vercel"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={mistake ? true : undefined}
          aria-describedby={mistake ? `${id}-mistake` : undefined}
        />
        {mistake && (
          <p id={`${id}-mistake`} className="mt-1.5 text-[0.8125rem] leading-5 text-danger-fg">
            {mistake}
          </p>
        )}
      </div>
    </div>
  );
}
