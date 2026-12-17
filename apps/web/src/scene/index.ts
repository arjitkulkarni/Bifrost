/**
 * Public entry of the scene. Load it lazily: `lazy(() => import('@/scene'))` works because the
 * component is also the default export. Code that only needs the graph maths can import
 * '@/scene/graph', which pulls in neither React nor WebGL.
 */
export { ImpactScene, ImpactScene as default, type ImpactSceneProps } from './ImpactScene';
export { impactFrom, planBlast, describeImpact } from './graph';
export { layoutNodes, type SceneLayout } from './layout';
export type { GateState, SceneEdge, SceneNode, SceneStatus, ShownStatus } from './types';
