import mongoose, { Schema, Types, model, type Model } from 'mongoose';
import {
  COMPONENT_KINDS,
  CONFIDENCES,
  CRITICALITIES,
  EDGE_KINDS,
  INTEGRATION_PROVIDERS,
  NODE_KINDS,
  type ComponentKind,
  type Confidence,
  type Criticality,
  type EdgeKind,
  type IntegrationProvider,
  type NodeKind,
  type RiskPolicy,
} from '@bifrost/shared';

/** Projects, repositories, components, integrations and the persisted project dependency graph. */

const getModel = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? model<T>(name, schema);

// ── Project ────────────────────────────────────────────────────────────
export interface IProject {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  name: string;
  slug: string;
  description: string;
  /** Risk policy snapshot (weights, bands, gates). Validated with riskPolicySchema on write. */
  policy: RiskPolicy;
  /** Current generation of graphNodes/dependencyEdges — swapped atomically after a rebuild. */
  graphGeneration: number;
  graphGeneratedAt: Date | null;
  graphSnapshots: Record<string, string>;
  graphLimitations: string[];
  createdBy: Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}
const projectSchema = new Schema<IProject>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    name: { type: String, required: true, trim: true, maxlength: 100 },
    slug: { type: String, required: true, lowercase: true, maxlength: 120 },
    description: { type: String, default: '', maxlength: 1000 },
    policy: { type: Schema.Types.Mixed, required: true },
    graphGeneration: { type: Number, default: 0 },
    graphGeneratedAt: { type: Date, default: null },
    graphSnapshots: { type: Schema.Types.Mixed, default: {} },
    graphLimitations: { type: [String], default: [] },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
  },
  { timestamps: true, minimize: false },
);
projectSchema.index({ organizationId: 1, slug: 1 }, { unique: true });
export const Project = getModel('Project', projectSchema);

// ── Repository ─────────────────────────────────────────────────────────
export interface IRepository {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  provider: 'github' | 'local';
  /** Stable key used in graph node ids — "owner/name". */
  repoKey: string;
  fullName: string;
  owner: string;
  name: string;
  defaultBranch: string;
  htmlUrl: string | null;
  githubRepoId: number | null;
  /** Local provider only (development). */
  localPath: string | null;
  webhook: {
    hookId: number | null;
    secretEnc: string | null;
    status: 'active' | 'missing' | 'error' | 'not_applicable';
    lastDeliveryAt: Date | null;
    lastError: string | null;
  };
  config: {
    status: 'valid' | 'missing' | 'invalid' | 'unknown';
    issues: string[];
    raw: unknown;
    fetchedSha: string | null;
  };
  runner: { mode: 'github_actions' | 'local' | 'none'; workflowFile: string };
  lastSyncedAt: Date | null;
  /** Why the last synchronisation failed; null after a successful one. */
  lastSyncError: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const repositorySchema = new Schema<IRepository>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    provider: { type: String, enum: ['github', 'local'], required: true },
    repoKey: { type: String, required: true },
    fullName: { type: String, required: true },
    owner: { type: String, required: true },
    name: { type: String, required: true },
    defaultBranch: { type: String, default: 'main' },
    htmlUrl: { type: String, default: null },
    githubRepoId: { type: Number, default: null, index: true },
    localPath: { type: String, default: null },
    webhook: {
      hookId: { type: Number, default: null },
      secretEnc: { type: String, default: null, select: false },
      status: {
        type: String,
        enum: ['active', 'missing', 'error', 'not_applicable'],
        default: 'missing',
      },
      lastDeliveryAt: { type: Date, default: null },
      lastError: { type: String, default: null },
    },
    config: {
      status: {
        type: String,
        enum: ['valid', 'missing', 'invalid', 'unknown'],
        default: 'unknown',
      },
      issues: { type: [String], default: [] },
      raw: { type: Schema.Types.Mixed, default: null },
      fetchedSha: { type: String, default: null },
    },
    runner: {
      mode: { type: String, enum: ['github_actions', 'local', 'none'], default: 'github_actions' },
      workflowFile: { type: String, default: 'bifrost-validate.yml' },
    },
    lastSyncedAt: { type: Date, default: null },
    lastSyncError: { type: String, default: null },
  },
  { timestamps: true, minimize: false },
);
repositorySchema.index({ projectId: 1, repoKey: 1 }, { unique: true });
repositorySchema.index({ organizationId: 1, projectId: 1 });
repositorySchema.index({ 'webhook.hookId': 1 }, { sparse: true });
repositorySchema.index({ fullName: 1 });
export const Repository = getModel('Repository', repositorySchema);

// ── Component ──────────────────────────────────────────────────────────
export interface IComponent {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  repositoryId: Types.ObjectId;
  repoKey: string;
  componentKey: string;
  /** Graph node id: component:<repoKey>:<componentKey>. */
  nodeId: string;
  name: string;
  kind: ComponentKind;
  paths: string[];
  criticality: Criticality;
  /** Set by a person. A synchronisation then keeps it instead of taking the value of the config file. */
  criticalityOverridden: boolean;
  source: 'config' | 'manual';
  createdAt: Date;
  updatedAt: Date;
}
const componentSchema = new Schema<IComponent>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    projectId: { type: Schema.Types.ObjectId, ref: 'Project', required: true },
    repositoryId: { type: Schema.Types.ObjectId, ref: 'Repository', required: true, index: true },
    repoKey: { type: String, required: true },
    componentKey: { type: String, required: true },
    nodeId: { type: String, required: true },
    name: { type: String, required: true },
    kind: { type: String, enum: COMPONENT_KINDS, required: true },
    paths: { type: [String], default: [] },
    criticality: { type: String, enum: CRITICALITIES, default: 'medium' },
    criticalityOverridden: { type: Boolean, default: false },
    source: { type: String, enum: ['config', 'manual'], default: 'config' },
  },
  { timestamps: true },
);
componentSchema.index({ projectId: 1, nodeId: 1 }, { unique: true });
export const Component = getModel('Component', componentSchema);

// ── IntegrationConfig ──────────────────────────────────────────────────
export interface IIntegrationConfig {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  provider: IntegrationProvider;
  status: 'connected' | 'error';
  accountLabel: string | null;
  /** AES-256-GCM envelope. Never returned by the API. */
  tokenEnc: string | null;
  tokenLast4: string | null;
  /** Provider-specific, non-secret settings (e.g. Vercel teamId and repoKey→projectId map). */
  settings: Record<string, unknown>;
  connectedBy: Types.ObjectId;
  connectedAt: Date;
  lastError: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const integrationConfigSchema = new Schema<IIntegrationConfig>(
  {
    organizationId: { type: Schema.Types.ObjectId, ref: 'Organization', required: true },
    provider: { type: String, enum: INTEGRATION_PROVIDERS, required: true },
    status: { type: String, enum: ['connected', 'error'], default: 'connected' },
    accountLabel: { type: String, default: null },
    tokenEnc: { type: String, default: null, select: false },
    tokenLast4: { type: String, default: null },
    settings: { type: Schema.Types.Mixed, default: {} },
    connectedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    connectedAt: { type: Date, required: true },
    lastError: { type: String, default: null },
  },
  { timestamps: true, minimize: false },
);
integrationConfigSchema.index({ organizationId: 1, provider: 1 }, { unique: true });
export const IntegrationConfig = getModel('IntegrationConfig', integrationConfigSchema);

// ── Project dependency graph (generation-swapped) ──────────────────────
export interface IGraphNode {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  generation: number;
  nodeId: string;
  kind: NodeKind;
  label: string;
  repoKey: string | null;
  componentId: string | null;
  file: string | null;
  meta: Record<string, unknown>;
}
const graphNodeSchema = new Schema<IGraphNode>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    generation: { type: Number, required: true },
    nodeId: { type: String, required: true },
    kind: { type: String, enum: NODE_KINDS, required: true },
    label: { type: String, required: true },
    repoKey: { type: String, default: null },
    componentId: { type: String, default: null },
    file: { type: String, default: null },
    meta: { type: Schema.Types.Mixed, default: {} },
  },
  { minimize: false },
);
graphNodeSchema.index({ projectId: 1, generation: 1, nodeId: 1 }, { unique: true });
graphNodeSchema.index({ projectId: 1, generation: 1, kind: 1 });
export const GraphNode = getModel('GraphNode', graphNodeSchema);

export interface IDependencyEdge {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  generation: number;
  edgeId: string;
  from: string;
  to: string;
  kind: EdgeKind;
  confidence: Confidence;
  provenance: {
    extractor: string;
    location?: { repoKey: string; file: string; line: number };
    note?: string;
  };
}
const dependencyEdgeSchema = new Schema<IDependencyEdge>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    generation: { type: Number, required: true },
    edgeId: { type: String, required: true },
    from: { type: String, required: true },
    to: { type: String, required: true },
    kind: { type: String, enum: EDGE_KINDS, required: true },
    confidence: { type: String, enum: CONFIDENCES, required: true },
    provenance: { type: Schema.Types.Mixed, required: true },
  },
  { minimize: false },
);
dependencyEdgeSchema.index({ projectId: 1, generation: 1, edgeId: 1 }, { unique: true });
dependencyEdgeSchema.index({ projectId: 1, generation: 1, to: 1 });
dependencyEdgeSchema.index({ projectId: 1, generation: 1, from: 1 });
export const DependencyEdge = getModel('DependencyEdge', dependencyEdgeSchema);
