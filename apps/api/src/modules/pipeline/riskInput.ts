import type { AssessRiskInput } from '@bifrost/engine';
import type { Criticality, EvidenceForRisk, RiskPolicy } from '@bifrost/shared';
import type { Types } from 'mongoose';
import {
  ChangeAnalysis,
  Component,
  EvidenceRecord,
  type IChangeAnalysis,
  type IEvidenceRecord,
  type IValidationRun,
} from '../../db/models';

/**
 * Puts together what the risk calculation reads. The stored decision, a new assessment and the
 * preview of another policy all use this, so they cannot come to different results.
 */

type RunRow = Pick<
  IValidationRun,
  '_id' | 'organizationId' | 'projectId' | 'analysisId' | 'checksPlanned'
>;
type EvidenceRow = Pick<
  IEvidenceRecord,
  | 'validationRunId'
  | 'evidenceId'
  | 'key'
  | 'category'
  | 'status'
  | 'severity'
  | 'required'
  | 'executor'
  | 'relatedNodeIds'
  | 'finishedAt'
>;

export interface RunFacts {
  evidence: EvidenceRow[];
  impact: IChangeAnalysis['impact'];
  criticality: Record<string, Criticality>;
}

/** Facts per run id. A run whose rows have been deleted has no entry. All runs share one project. */
export async function loadRunFacts(
  owner: { organizationId: Types.ObjectId; projectId: Types.ObjectId },
  runs: readonly RunRow[],
): Promise<Map<string, RunFacts>> {
  const { organizationId, projectId } = owner;
  const runIds = runs.map((run) => run._id);
  const [evidence, analyses, components] = await Promise.all([
    EvidenceRecord.find({ organizationId, validationRunId: { $in: runIds } })
      .sort({ sequence: 1 })
      .select(
        'validationRunId evidenceId key category status severity required executor relatedNodeIds finishedAt',
      )
      .lean<EvidenceRow[]>(),
    ChangeAnalysis.find({ organizationId, _id: { $in: runs.map((run) => run.analysisId) } })
      .select('impact declaredCriticality')
      .lean<Array<Pick<IChangeAnalysis, '_id' | 'impact' | 'declaredCriticality'>>>(),
    Component.find({ organizationId, projectId })
      .select('nodeId criticality')
      .lean<Array<{ nodeId: string; criticality: Criticality }>>(),
  ]);
  const byRun = new Map<string, EvidenceRow[]>();
  for (const row of evidence) {
    const key = String(row.validationRunId);
    const rows = byRun.get(key);
    if (rows) rows.push(row);
    else byRun.set(key, [row]);
  }
  const byId = new Map(analyses.map((analysis) => [String(analysis._id), analysis]));

  return new Map(
    runs.flatMap((run): Array<[string, RunFacts]> => {
      const analysis = byId.get(String(run.analysisId));
      const rows = byRun.get(String(run._id)) ?? [];
      // Fewer rows than planned checks would turn a missing result into no check at all.
      if (!analysis || rows.length < run.checksPlanned) return [];
      const { impact, declaredCriticality } = analysis;
      // What people have set for a component wins over what its repository declares.
      const all = new Map(
        [...(declaredCriticality ?? []), ...components].map((c) => [c.nodeId, c.criticality]),
      );
      const criticality = Object.fromEntries(
        impact.affectedComponents.flatMap((id) => (all.has(id) ? [[id, all.get(id)!]] : [])),
      );
      return [[String(run._id), { evidence: rows, impact, criticality }]];
    }),
  );
}

/**
 * Details are left out: the calculation never reads them, and they contain durations, which would
 * make two equal results look different.
 */
export const riskInputOf = (facts: RunFacts, policy: RiskPolicy): AssessRiskInput => ({
  evidence: facts.evidence.map((row): EvidenceForRisk => ({
    evidenceId: row.evidenceId,
    key: row.key,
    category: row.category,
    status: row.status,
    severity: row.severity,
    required: row.required,
    executor: row.executor,
    relatedNodeIds: row.relatedNodeIds,
  })),
  impact: facts.impact,
  componentCriticality: facts.criticality,
  policy,
});
