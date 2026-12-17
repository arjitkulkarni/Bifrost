import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { CirclePlay } from 'lucide-react';
import { useComponents } from '@/data/hooks';
import type { PullRequestReport } from '@/data/types';
import { Button, DECISION_LOOK } from '@/components/ui';
import { cn } from '@/lib/cn';
import { buildCrossing } from './crossing';

const ImpactScene = lazy(() => import('@/scene'));

/** Long enough for the spread to reach production and the gate to move. */
const STORY_MS = 8_000;
/** The spread plays by itself the first time a report is opened, then only when asked. */
const played = new Set<string>();

export interface CrossingSceneProps {
  report: PullRequestReport;
  selected?: string | null;
  onSelect?: (id: string | null) => void;
  /** Must give the scene a height. */
  className?: string;
}

/** The pull request as a bridge: what it reaches, what checked it, and the gate to production. */
export function CrossingScene({
  report,
  selected = null,
  onSelect,
  className,
}: CrossingSceneProps) {
  const { id, number, projectId } = report.pullRequest;
  const components = useComponents(projectId);
  const crossing = useMemo(
    () => (components.data ? buildCrossing(report, components.data) : null),
    [report, components.data],
  );
  const start = crossing?.start ?? null;
  const [playing, setPlaying] = useState(false);

  useEffect(() => {
    if (!start || played.has(id)) return;
    played.add(id);
    setPlaying(true);
  }, [id, start]);

  // Afterwards the picture goes back to showing every result, including parts the spread missed.
  useEffect(() => {
    if (!playing) return;
    const timer = setTimeout(() => setPlaying(false), STORY_MS);
    return () => clearTimeout(timer);
  }, [playing, id]);

  // Results that arrive during a run must not wait for a pulse to reach them.
  const spreading = playing && report.progress === null;
  const gate =
    report.risk && !report.progress
      ? `which is ${DECISION_LOOK[report.risk.decision].label.toLowerCase()}`
      : 'which is not decided yet';

  return (
    <div className={cn('relative', className)}>
      {crossing ? (
        <Suspense fallback={<ScenePlaceholder />}>
          <ImpactScene
            mode="panel"
            nodes={crossing.nodes}
            edges={crossing.edges}
            layers={crossing.layers}
            origin={spreading ? start : null}
            selected={crossing.nodes.some((n) => n.id === selected) ? selected : null}
            onSelect={onSelect}
            ariaLabel={`Impact map of pull request ${number}: changed and dependent parts, the checks that looked at them, and the gate to production, ${gate}`}
          />
        </Suspense>
      ) : (
        <ScenePlaceholder />
      )}
      {start && !report.progress && (
        <Button
          size="sm"
          className="absolute top-0 left-0 z-10"
          icon={<CirclePlay aria-hidden />}
          disabled={spreading}
          data-tour="spread"
          onClick={() => setPlaying(true)}
        >
          Play the spread
        </Button>
      )}
    </div>
  );
}

const ScenePlaceholder = () => (
  <div role="status" className="grid h-full place-items-center text-sm text-ink-muted">
    Drawing the impact map
  </div>
);
