import { Select, useParamState } from '@/components/ui';
import { useProjects } from '@/data/hooks';

/** The project in the URL (`?project=<id>`). An id that is not in the workspace reads as "all". */
export function useProjectParam(): string {
  const projects = useProjects();
  const ids = projects.data ? ['', ...projects.data.map((p) => p.id)] : null;
  return useParamState('project', ids, '')[0];
}

export function ProjectFilter({
  value,
  onValueChange,
  className,
}: {
  value: string;
  onValueChange: (id: string) => void;
  className?: string;
}) {
  const projects = useProjects();
  return (
    <Select
      size="sm"
      className={className}
      aria-label="Project"
      value={value}
      onValueChange={onValueChange}
      options={[
        { value: '', label: 'All projects' },
        ...(projects.data ?? []).map((p) => ({ value: p.id, label: p.name })),
      ]}
    />
  );
}
