import type { DecisionInputDTO } from '@bifrost/shared';
import { criticalityMap, effectiveEvidence, isRunActive, toRiskEvidence } from './derive';
import type { WorkspaceState } from './types';

/** What the decision of every open pull request in a project is calculated from. */
export function decisionInputs(state: WorkspaceState, projectId: string): DecisionInputDTO[] {
  const componentCriticality = criticalityMap(state);
  return Object.values(state.pulls)
    .filter((p) => p.projectId === projectId && p.githubState === 'open')
    .map((p) => ({
      pullRequestId: p.id,
      number: p.number,
      title: p.title,
      repoFullName: p.repoKey,
      running: isRunActive(p),
      evidence: effectiveEvidence(p).map(toRiskEvidence),
      impact: p.impact,
      componentCriticality,
    }));
}
