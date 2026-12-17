import type { ApiKeyDTO, ComponentDTO, OutboundWebhookDTO, RepositoryDTO } from '@bifrost/shared';
import { stableId } from '../ids';
import { DEFAULT_POLICY } from '../policy';
import type {
  AuditDraft,
  StoredGraph,
  StoredProject,
  StoredPull,
  StoredRelease,
  WorkspaceState,
} from '../types';
import { seedAudit } from './audit';
import { CHECKOUT, LEDGER } from './checkout.graph';
import { CHECKOUT_PULLS } from './checkout.pulls';
import { CUSTOMER } from './customer.graph';
import { CUSTOMER_PULLS } from './customer.pulls';
import { DELIVERY, OPS } from './delivery.graph';
import { DELIVERY_PULLS } from './delivery.pulls';
import { expandHistory } from './history';
import { CHECKOUT_HISTORY } from './history.checkout';
import { CUSTOMER_HISTORY } from './history.customer';
import { DELIVERY_HISTORY } from './history.delivery';
import { PEOPLE } from './people';
import { buildPull, type PullSpec, type RepoContext } from './pull';

/**
 * The sample workspace as a pure function of `anchor`: the same anchor always gives the same
 * state, which is what lets the store persist only what a visitor changed.
 */

const PROJECTS = [
  {
    source: CUSTOMER,
    history: CUSTOMER_HISTORY,
    pulls: CUSTOMER_PULLS as Record<string, PullSpec[]>,
  },
  {
    source: CHECKOUT,
    history: CHECKOUT_HISTORY,
    pulls: CHECKOUT_PULLS as Record<string, PullSpec[]>,
  },
  {
    source: DELIVERY,
    history: DELIVERY_HISTORY,
    pulls: DELIVERY_PULLS as Record<string, PullSpec[]>,
  },
];

export function buildSeed(anchor: number): { state: WorkspaceState; audit: AuditDraft[] } {
  const ago = (days: number) => new Date(anchor - days * 86_400_000).toISOString();
  const projects: StoredProject[] = [];
  const repositories: WorkspaceState['repositories'] = [];
  const components: ComponentDTO[] = [];
  const graphs: Record<string, StoredGraph> = {};
  const pulls: Record<string, StoredPull> = {};
  const releases: StoredRelease[] = [];

  for (const { source, history, pulls: crafted } of PROJECTS) {
    const projectId = stableId(`project:${source.key}`);
    const repoKeys = [...new Set(source.components.map((c) => c.repoKey))];
    const snapshots: Record<string, string> = {};
    for (const repoKey of repoKeys) {
      const ctx: RepoContext = {
        projectId,
        repoKey,
        graph: source.graph,
        components: source.components,
        anchor,
      };
      const specs = [
        ...history.filter((r) => r.repo === repoKey).map((r) => expandHistory(r, ctx)),
        ...(crafted[repoKey] ?? []),
      ];
      let latest: { at: string; sha: string } | null = null;
      for (const spec of specs) {
        const { pull, release } = buildPull(spec, ctx);
        pulls[pull.id] = pull;
        if (!release || !pull.mergedAt) continue;
        releases.push(release);
        if (!latest || pull.mergedAt > latest.at)
          latest = { at: pull.mergedAt, sha: release.mergeSha };
      }
      if (latest) snapshots[repoKey] = latest.sha;
      repositories.push(repository(repoKey, projectId, ago));
    }
    components.push(
      ...source.components.map<ComponentDTO>((c) => ({
        id: stableId(c.id),
        projectId,
        repositoryId: stableId(`repo:${c.repoKey}`),
        repoKey: c.repoKey,
        componentKey: c.key,
        nodeId: c.id,
        name: c.name,
        kind: c.kind,
        paths: c.paths,
        criticality: c.criticality,
        source: c.repoKey === OPS ? 'manual' : 'config',
      })),
    );
    graphs[projectId] = {
      graph: source.graph,
      generatedAt: ago(0.2),
      snapshots,
      limitations: source.limitations,
    };
    projects.push({
      id: projectId,
      name: source.name,
      slug: source.slug,
      description: source.description,
      policy: DEFAULT_POLICY,
      createdAt: ago(source.createdDaysAgo),
      updatedAt: ago(source.createdDaysAgo),
    });
  }

  const people = Object.values(PEOPLE);
  const state: WorkspaceState = {
    anchor: new Date(anchor).toISOString(),
    organization: {
      id: stableId('organization:acme'),
      name: 'Acme (sample)',
      slug: 'acme-sample',
      settings: { aiEnabled: false, aiModel: null, dataRetentionDays: 180 },
      createdAt: ago(210),
    },
    projects,
    repositories,
    components,
    graphs,
    pulls,
    releases,
    members: people.map((p) => ({
      userId: p.id,
      name: p.name,
      email: p.email,
      role: p.role,
      joinedAt: ago(p.joinedDaysAgo),
    })),
    webhooks: webhooks(ago),
    apiKeys: apiKeys(ago),
    audit: [],
    tampered: null,
  };
  return { state, audit: seedAudit(state) };
}

function repository(
  repoKey: string,
  projectId: string,
  ago: (days: number) => string,
): Omit<RepositoryDTO, 'componentCount'> {
  const configured = repoKey !== OPS;
  return {
    id: stableId(`repo:${repoKey}`),
    projectId,
    provider: 'github',
    repoKey,
    fullName: repoKey,
    defaultBranch: 'main',
    // The repositories are made up, so there is no page to link to.
    htmlUrl: null,
    configStatus: configured ? 'valid' : 'missing',
    configIssues: configured
      ? []
      : ['bifrost.config.json was not found on main. The component was added by hand.'],
    webhookStatus: 'active',
    runnerStatus: repoKey === LEDGER ? 'not_configured' : 'github_actions',
    lastSyncedAt: ago(0.2),
    createdAt: ago(148),
  };
}

const webhooks = (ago: (days: number) => string): OutboundWebhookDTO[] => [
  {
    id: stableId('webhook:release-channel'),
    name: 'Release channel',
    url: 'https://automation.example.com/hooks/release-channel',
    events: ['pull_request.blocked', 'release.created', 'release.outcome_recorded'],
    active: true,
    lastDeliveryStatus: 200,
    lastDeliveryAt: ago(0.2),
    failureCount: 0,
    createdAt: ago(120),
  },
  {
    id: stableId('webhook:weekly-digest'),
    name: 'Weekly digest',
    url: 'https://automation.example.com/hooks/weekly-digest',
    events: ['readiness.decided', 'approval.recorded'],
    active: true,
    lastDeliveryStatus: 503,
    lastDeliveryAt: ago(0.9),
    failureCount: 2,
    createdAt: ago(64),
  },
  {
    id: stableId('webhook:on-call'),
    name: 'On-call ticket',
    url: 'https://tickets.example.com/inbound/bifrost',
    events: ['validation.failed'],
    active: false,
    lastDeliveryStatus: null,
    lastDeliveryAt: null,
    failureCount: 0,
    createdAt: ago(18),
  },
];

const apiKeys = (ago: (days: number) => string): ApiKeyDTO[] => [
  {
    id: stableId('api-key:dashboard'),
    name: 'Release dashboard',
    prefix: 'bfk_sample_7c1d',
    scopes: ['analytics:read', 'pull_requests:read'],
    lastUsedAt: ago(0.04),
    expiresAt: ago(-92),
    createdAt: ago(88),
  },
  {
    id: stableId('api-key:incidents'),
    name: 'Incident import',
    prefix: 'bfk_sample_e09a',
    scopes: ['outcomes:write'],
    lastUsedAt: ago(13.5),
    expiresAt: null,
    createdAt: ago(61),
  },
];
