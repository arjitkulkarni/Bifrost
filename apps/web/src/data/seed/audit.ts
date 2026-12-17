import type { AuditLogDTO } from '@bifrost/shared';
import { scoreRisk } from '@bifrost/engine/risk';
import { DEFAULT_POLICY } from '../policy';
import type { AuditDraft, StoredPull, WorkspaceState } from '../types';
import { PEOPLE } from './people';

/** Derives the audit history from the sample facts, so the log can never disagree with the data. */

const SYSTEM: AuditLogDTO['actor'] = { type: 'system', id: null, name: 'Bifröst' };
const user = (name: string): AuditLogDTO['actor'] => {
  const person = Object.values(PEOPLE).find((p) => p.name === name);
  return { type: 'user', id: person?.id ?? null, name };
};

export function seedAudit(state: WorkspaceState): AuditDraft[] {
  const entries: Array<AuditDraft & { createdAt: string }> = [];
  const owner = user(PEOPLE.robin.name);
  const add = (
    createdAt: string,
    actor: AuditLogDTO['actor'],
    action: string,
    type: string,
    id: string | null,
    metadata: Record<string, unknown>,
  ) => entries.push({ createdAt, actor, action, target: { type, id }, metadata });

  add(
    state.organization.createdAt,
    owner,
    'organization.created',
    'organization',
    state.organization.id,
    { name: state.organization.name },
  );
  for (const m of state.members) {
    if (m.role !== 'owner')
      add(m.joinedAt, owner, 'member.added', 'member', m.userId, { email: m.email, role: m.role });
  }
  for (const p of state.projects)
    add(p.createdAt, owner, 'project.created', 'project', p.id, {
      name: p.name,
      policy: DEFAULT_POLICY.version,
    });
  for (const r of state.repositories)
    add(r.createdAt, user(PEOPLE.mara.name), 'repository.connected', 'repository', r.id, {
      repository: r.fullName,
    });
  for (const w of state.webhooks)
    add(w.createdAt, user(PEOPLE.mara.name), 'webhook.created', 'webhook', w.id, {
      name: w.name,
      events: w.events,
    });
  for (const k of state.apiKeys)
    add(k.createdAt, owner, 'api_key.created', 'api_key', k.id, {
      name: k.name,
      prefix: k.prefix,
      scopes: k.scopes,
    });

  const criticality = Object.fromEntries(state.components.map((c) => [c.nodeId, c.criticality]));
  const assess = (pull: StoredPull) =>
    scoreRisk({
      evidence: pull.evidence,
      impact: pull.impact,
      componentCriticality: criticality,
      policy: DEFAULT_POLICY,
    });

  for (const pull of Object.values(state.pulls)) {
    const label = { repository: pull.repoKey, number: pull.number };
    const { decision, score } = assess(pull);
    add(pull.assessedAt, SYSTEM, 'decision.recorded', 'pull_request', pull.id, {
      ...label,
      decision,
      score,
      headSha: pull.headSha,
    });
    for (const a of pull.approvals) {
      add(a.createdAt, user(a.user.name), 'approval.recorded', 'pull_request', pull.id, {
        ...label,
        action: a.action,
        decision: a.decisionAtTime,
        headSha: a.headSha,
        role: a.role,
        ...(a.comment ? { comment: a.comment } : {}),
      });
    }
  }
  for (const r of state.releases) {
    const pull = state.pulls[r.pullRequestId]!;
    const label = { repository: pull.repoKey, number: pull.number };
    add(
      pull.mergedAt!,
      { type: 'webhook', id: null, name: 'github' },
      'release.created',
      'release',
      r.id,
      { ...label, mergeSha: r.mergeSha },
    );
    if (r.outcomeRecordedAt) {
      add(
        r.outcomeRecordedAt,
        user(PEOPLE.tobias.name),
        'release.outcome_recorded',
        'release',
        r.id,
        { ...label, outcome: r.outcome },
      );
    }
  }
  return entries.sort(
    (a, b) => a.createdAt.localeCompare(b.createdAt) || a.action.localeCompare(b.action),
  );
}
