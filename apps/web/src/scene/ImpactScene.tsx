/**
 * React wrapper for the impact scene. It owns the DOM (labels, node list, live summary) and
 * hands everything that moves to the engine.
 */
import { lazy, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { SceneEngine } from './engine';
import { describeImpact, impactFrom, planBlast } from './graph';
import { NodeList } from './NodeList';
import { SceneLabels } from './SceneLabels';
import type { GateState, SceneEdge, SceneNode, ShownStatus } from './types';

/** Only downloaded by the few browsers without WebGL2. */
const StaticScene = lazy(() => import('./StaticScene'));

export interface ImpactSceneProps {
  nodes: SceneNode[];
  /** `from` depends on `to`. */
  edges: SceneEdge[];
  /** Setting this plays the blast radius outwards from that node; null resets the scene. */
  origin: string | null;
  /** Tap, click or keyboard choice of a node; null when empty space is clicked. */
  onSelect?: (id: string | null) => void;
  /** Extra highlight ring, for example the row focused in a list next to the scene. */
  selected?: string | null;
  mode?: 'hero' | 'panel';
  /** Height of the scene. It fills its box unless this says otherwise. */
  className?: string;
  ariaLabel: string;
  /** Captions engraved on the plates, in layer order. */
  layers?: readonly string[];
  /** Called when the browser has no WebGL2 and a still drawing is shown, which cannot be turned. */
  onStatic?: () => void;
}

/** Callers often build arrays inline; only a real difference may rebuild the scene. */
function useStable<T>(value: T): T {
  const key = JSON.stringify(value);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` is the value
  return useMemo(() => value, [key]);
}

export function ImpactScene({
  nodes: givenNodes,
  edges: givenEdges,
  origin,
  onSelect,
  selected = null,
  mode = 'hero',
  className = 'h-full',
  ariaLabel,
  layers,
  onStatic,
}: ImpactSceneProps) {
  const nodes = useStable(givenNodes);
  const edges = useStable(givenEdges);
  const host = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const labels = useRef<HTMLDivElement>(null);
  const engine = useRef<SceneEngine | null>(null);
  const select = useRef(onSelect);
  const fallback = useRef(onStatic);

  const [supported, setSupported] = useState(true);
  const [hovered, setHovered] = useState<string | null>(null);
  const [live, setLive] = useState<{ shown: ReadonlyMap<string, ShownStatus>; gate: GateState }>({
    shown: new Map(),
    gate: 'idle',
  });

  useLayoutEffect(() => {
    select.current = onSelect;
    fallback.current = onStatic;
  });

  useEffect(() => {
    const scene = new SceneEngine(host.current!, stage.current!, {
      select: (id) => select.current?.(id),
      reveal: (shown, gate) => setLive({ shown, gate }),
      hover: setHovered,
      unsupported: () => {
        setSupported(false);
        fallback.current?.();
      },
    });
    engine.current = scene;
    return () => {
      engine.current = null;
      scene.dispose();
    };
  }, []);

  useEffect(() => {
    engine.current?.update({ nodes, edges, origin, selected, mode });
  }, [nodes, edges, origin, selected, mode]);

  // Label text changed, so their sizes did too. Fonts arriving late also change them.
  useLayoutEffect(() => {
    const measure = () => {
      const root = labels.current;
      if (!root || !engine.current) return;
      const tags = new Map<string, HTMLElement>();
      for (const el of root.querySelectorAll<HTMLElement>('[data-node]')) {
        tags.set(el.dataset.node!, el);
      }
      engine.current.overlay.attach(tags, [
        ...root.querySelectorAll<HTMLElement>('[data-caption]'),
      ]);
      engine.current.wake();
    };
    measure();
    let current = true;
    void document.fonts?.ready.then(() => current && measure());
    return () => {
      current = false;
    };
  }, [nodes, live, hovered, layers, supported]);

  const hops = useMemo(() => impactFrom(nodes, edges, origin), [nodes, edges, origin]);
  const summary = useMemo(() => describeImpact(nodes, edges, origin), [nodes, edges, origin]);
  const final = useMemo(
    () => (supported ? null : planBlast(nodes, edges, origin, mode === 'panel')),
    [supported, nodes, edges, origin, mode],
  );
  const shown = final?.shown ?? live.shown;

  return (
    <div
      ref={host}
      // No class merging here: that helper is 9 KB, and the landing page loads this file early.
      className={`relative isolate w-full select-none overflow-hidden ${className}`}
      style={{ touchAction: 'pan-y' }}
    >
      <div ref={stage} role="img" aria-label={ariaLabel} className="absolute inset-0">
        {final && (
          <Suspense fallback={null}>
            <StaticScene
              nodes={nodes}
              edges={edges}
              blast={final}
              layers={layers}
              onSelect={onSelect}
            />
          </Suspense>
        )}
      </div>
      {supported && (
        <SceneLabels
          rootRef={labels}
          nodes={nodes}
          shown={shown}
          gate={live.gate}
          hops={hops}
          detailed={hovered ?? selected}
          layers={layers}
        />
      )}
      {onSelect && (
        <NodeList
          label={ariaLabel}
          nodes={nodes}
          shown={shown}
          current={origin ?? selected}
          onSelect={onSelect}
          onFocusNode={(id) => engine.current?.hover(id)}
        />
      )}
      <p className="sr-only" aria-live="polite">
        {summary}
      </p>
    </div>
  );
}
