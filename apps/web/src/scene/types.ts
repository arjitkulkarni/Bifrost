/** Public data contract of the scene. Plain data only, so callers never touch WebGL. */

export type SceneStatus = 'changed' | 'failed' | 'warning' | 'passed' | 'unknown' | 'idle';

export interface SceneNode {
  id: string;
  label: string;
  sublabel?: string;
  /** Position along the bridge: 0 is the near plate, the highest value is the far end. */
  layer: number;
  /** Decides the solid's shape, see `partsFor` in shapes.ts. Unknown kinds get a plain block. */
  kind: string;
  /** Outcome revealed when the blast radius reaches this node. */
  status?: SceneStatus;
}

export interface SceneEdge {
  /** The dependent: `from` depends on `to`, so impact travels from `to` to `from`. */
  from: string;
  to: string;
}

/** What a node currently shows. `affected` = reached by the change, no outcome supplied. */
export type ShownStatus = SceneStatus | 'affected';

/** State of the last span, the crossing into production. */
export type GateState = 'idle' | 'ready' | 'warning' | 'incomplete' | 'blocked';
