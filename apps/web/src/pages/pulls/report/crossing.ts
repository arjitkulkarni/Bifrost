import type { ComponentDTO, Decision, EvidenceCategory } from '@bifrost/shared';
import { toSceneModel } from '@/data/sceneModel';
import type { PullRequestReport } from '@/data/types';
import { gateFrom, impactFrom } from '@/scene/graph';
import type { GateState, SceneEdge, SceneNode, SceneStatus } from '@/scene/types';
import { checksOf, isMissing, type CheckSlot } from './verdict';

/**
 * The scene for one pull request: the parts it reaches, then the checks that looked at them, then
 * production behind the gate. Showing the checks as their own plate is what makes the picture an
 * explanation: the arcs say which part a check speaks for, and the gate follows from the checks.
 */

export const PRODUCTION_ID = 'production';
const CHECK_PREFIX = 'check:';
/** Named by the key of the check, because a check that is still out has no evidence id. */
export const checkNodeId = (key: string) => `${CHECK_PREFIX}${key}`;
/** The check behind a node of the checks plate, or undefined for any other node. */
export const checkAt = (report: PullRequestReport, nodeId: string | null): CheckSlot | undefined =>
  nodeId?.startsWith(CHECK_PREFIX)
    ? checksOf(report).find((check) => checkNodeId(check.key) === nodeId)
    : undefined;

/**
 * toSceneModel separates endpoints from service code and pages from API clients. Here that would
 * leave every plate with two or three solids on it, so each pair shares one.
 */
const PLATE_OF = [0, 1, 1, 2, 2];
const CHECKS = 3;
const PRODUCTION = 4;
/** More arcs than this per check would hide the ones that matter. */
const MAX_ARCS_PER_CHECK = 2;

export const CATEGORY_LABEL: Record<EvidenceCategory, string> = {
  api_contract: 'Contract',
  database_migration: 'Migration',
  tests: 'Tests',
  typecheck: 'Types',
  build: 'Build',
  environment: 'Environment',
  preview: 'Preview',
  integration: 'Integration',
  security: 'Security',
  impact: 'Impact map',
};

const GATE_OF: Record<Decision, GateState> = {
  READY: 'ready',
  READY_WITH_WARNINGS: 'warning',
  INCOMPLETE: 'incomplete',
  BLOCKED: 'blocked',
};

export interface Crossing {
  nodes: SceneNode[];
  edges: SceneEdge[];
  /** Plate captions, one for each layer in use. */
  layers: string[];
  /** The changed part that reaches the most others: where the spread starts. */
  start: string | null;
}

function checkStatus({ record, required }: CheckSlot): SceneStatus {
  if (!record) return 'unknown';
  // An optional check without a result proves nothing and holds nothing up: no claim either way.
  if (isMissing(record.status)) return required ? 'unknown' : 'idle';
  if (record.status === 'skipped') return required ? 'warning' : 'idle';
  return record.status as 'passed' | 'failed' | 'warning';
}

function layerName(layer: number, nodes: readonly SceneNode[]): string {
  if (layer === 0) {
    const config = nodes.filter((n) => n.layer === 0 && n.kind === 'envVar').length;
    const all = nodes.filter((n) => n.layer === 0).length;
    return config === 0 ? 'Data' : config === all ? 'Config' : 'Data and config';
  }
  return ['', 'Service', 'Consumers', 'Checks', 'Production'][layer]!;
}

export function buildCrossing(
  report: PullRequestReport,
  components: readonly ComponentDTO[],
): Crossing | null {
  const { impact, impactGraph, risk } = report;
  if (!impact || !impactGraph) return null;

  const model = toSceneModel(impactGraph, { components, impact });
  const distance = new Map(impact.impacted.map((n) => [n.nodeId, n.distance]));
  const far = (id: string) => distance.get(id) ?? 0;
  const slots = checksOf(report).filter((check) => check.category !== 'impact');

  // Test files appear as the result of running them, on the checks plate.
  const code = model.nodes.filter((n) => n.kind !== 'testSuite');
  const parts = (code.length > 0 ? code : model.nodes)
    .map<SceneNode>((n) => {
      const found = slots.filter((c) => c.nodeIds.includes(n.id)).map(checkStatus);
      // A failure outranks "changed"; every other result gives way to it.
      const status = found.includes('failed')
        ? 'failed'
        : n.status === 'changed'
          ? 'changed'
          : ((['unknown', 'warning', 'passed'] as const).find((s) => found.includes(s)) ?? 'idle');
      // Screens get their own solid, so that a page can be told apart from a plain source file.
      const kind = n.kind === 'module' && n.label.endsWith('.tsx') ? 'page' : n.kind;
      // The timestamp in front of a migration's name crowds out its neighbours and says little.
      const label = n.label.replace(/^\d{8,}-/, '');
      return { ...n, label, kind, layer: PLATE_OF[n.layer]!, status };
    })
    .sort((a, b) => far(a.id) - far(b.id));

  const checks = slots.map<SceneNode>((check) => ({
    id: checkNodeId(check.key),
    label: CATEGORY_LABEL[check.category],
    sublabel: [check.record?.evidenceId ?? 'waiting', ...(check.required ? [] : ['optional'])].join(
      ', ',
    ),
    layer: CHECKS,
    kind: 'check',
    status: checkStatus(check),
  }));

  const drawn = new Set(parts.map((n) => n.id));
  const componentOf = new Map(impactGraph.nodes.map((n) => [n.id, n.componentId]));
  const arcs = slots.flatMap<SceneEdge>((check) => {
    const direct = check.nodeIds.filter((id) => drawn.has(id));
    // The parts furthest from the change are the ones a reader would not have thought of.
    const reach = Math.max(0, ...direct.map(far));
    const named = direct.filter((id) => far(id) === reach);
    // A result about a whole component is drawn from the component's part nearest the change.
    const nearest =
      parts.find((n) => check.nodeIds.includes(componentOf.get(n.id) ?? '')) ?? parts[0];
    const targets = named.length > 0 ? named : nearest ? [nearest.id] : [];
    return targets.slice(0, MAX_ARCS_PER_CHECK).map((to) => ({ from: checkNodeId(check.key), to }));
  });

  const nodes = [...checks, ...parts];
  const edges = [...model.edges.filter((e) => drawn.has(e.from) && drawn.has(e.to)), ...arcs];

  // The gate reads its verdict from the nodes. Where that cannot express the decision (a score
  // limit, a part nothing validated), drawing no gate is better than drawing a wrong one.
  const gate = gateFrom(nodes.map((n) => n.status));
  if (report.progress || (risk && gate === GATE_OF[risk.decision])) {
    nodes.push({
      id: PRODUCTION_ID,
      label: 'Production',
      layer: PRODUCTION,
      kind: 'production',
    });
    edges.push(...checks.map((c) => ({ from: PRODUCTION_ID, to: c.id })));
  }

  const used = [...new Set(nodes.map((n) => n.layer))].sort((a, b) => a - b);
  const changed = parts.filter((n) => far(n.id) === 0);
  const start = changed.reduce<{ id: string; reach: number } | null>((best, n) => {
    const reach = impactFrom(nodes, edges, n.id).size;
    return best && best.reach >= reach ? best : { id: n.id, reach };
  }, null);
  return {
    nodes,
    edges,
    layers: used.map((layer) => layerName(layer, nodes)),
    start: start?.id ?? null,
  };
}
