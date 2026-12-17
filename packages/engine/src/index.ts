/**
 * @bifrost/engine — public API.
 *
 *   extractRepoModel(snapshot)            → RepoModel           (src/extract)
 *   buildDependencyGraph(models)          → graph + links       (src/graph)
 *   deriveChangedNodes(...)               → ChangedNode[]       (src/graph)
 *   computeImpact(graph, changed)         → ImpactAnalysis      (src/graph)
 *   diffEndpointContracts(base, head)     → ContractChange[]    (src/contracts)
 *   checkContracts(...)                   → EvidenceDraft[]     (src/contracts)
 *   analyzeMigrations / checkEnvironment  → EvidenceDraft[]     (src/checks)
 *   checkSecrets / checkManifestPolicy    → EvidenceDraft | null (src/checks)
 *   planValidation(...)                   → ValidationPlan      (src/plan)
 *   analyzeChange(input)                  → ChangeAnalysisResult (src/analyze.ts — orchestrates the above)
 *   assessRisk(input)                     → RiskAssessmentResult (src/risk)
 *   scoreRisk(input)                      → the same without the input hash (src/risk/score.ts)
 *
 * A caller needs extractRepoModel, analyzeChange and assessRisk. checkSecrets and checkManifestPolicy
 * are not part of analyzeChange, so a caller adds their evidence itself. The rest is exported for
 * tools and tests that want a single step.
 *
 * @bifrost/engine/risk is scoreRisk alone. It needs neither Node.js nor zod, so a browser can use it.
 */

export * from './types';
export * from './util/paths';
export * from './util/hash';

export { extractRepoModel, type ExtractOptions } from './extract';
export { buildDependencyGraph, type BuiltGraph } from './graph/buildGraph';
export { matchConsumer } from './graph/matchEndpoints';
export { deriveChangedNodes, type ChangedNodesInput } from './graph/changedNodes';
export { computeImpact, type ImpactOptions } from './graph/impact';
export { diffEndpointContracts, checkContracts, type ContractCheckInput } from './contracts';
export { analyzeMigrations, type MigrationCheckInput } from './checks/migrations';
export { checkEnvironment, type EnvironmentCheckInput } from './checks/environment';
export { checkSecrets, type SecretsCheckInput } from './checks/secrets';
export {
  checkManifestPolicy,
  type ManifestPolicyInput,
  type ManifestVersion,
} from './checks/manifestPolicy';
export { planValidation, type PlanInput } from './plan/planner';
export { analyzeChange } from './analyze';
export { assessRisk, type AssessRiskInput } from './risk/assess';
export { scoreRisk, type RiskScore } from './risk/score';
