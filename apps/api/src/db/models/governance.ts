import mongoose, { Schema, Types, model, type Model } from 'mongoose';
import {
  APPROVAL_ACTIONS,
  DECISIONS,
  RELEASE_OUTCOMES,
  RISK_BANDS,
  ROLES,
  type ApprovalAction,
  type Decision,
  type ReleaseOutcome,
  type RiskBand,
  type Role,
} from '@bifrost/shared';

/** Human decisions, releases, deployments and the tamper-evident audit log. */

const getModel = <T>(name: string, schema: Schema<T>): Model<T> =>
  (mongoose.models[name] as Model<T> | undefined) ?? model<T>(name, schema);

// ── Approval ───────────────────────────────────────────────────────────
export interface IApproval {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  headSha: string;
  action: ApprovalAction;
  comment: string;
  userId: Types.ObjectId;
  userName: string;
  role: Role;
  decisionAtTime: Decision | null;
  assessmentId: Types.ObjectId | null;
  /**
   * Overrides only: the problems the person saw and accepted, as stable keys. An override stops
   * counting when a problem appears that is not in this list.
   */
  acceptedProblems: string[];
  createdAt: Date;
}
const approvalSchema = new Schema<IApproval>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, ref: 'PullRequest', required: true },
    headSha: { type: String, required: true },
    action: { type: String, enum: APPROVAL_ACTIONS, required: true },
    comment: { type: String, default: '', maxlength: 2000 },
    userId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    userName: { type: String, required: true },
    role: { type: String, enum: ROLES, required: true },
    decisionAtTime: { type: String, enum: [...DECISIONS, null], default: null },
    assessmentId: { type: Schema.Types.ObjectId, ref: 'RiskAssessment', default: null },
    acceptedProblems: { type: [String], default: [] },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);
approvalSchema.index({ pullRequestId: 1, createdAt: -1 });
approvalSchema.index({ organizationId: 1, createdAt: -1 });
export const Approval = getModel('Approval', approvalSchema);

// ── Release ────────────────────────────────────────────────────────────
export interface IRelease {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  repositoryId: Types.ObjectId;
  pullRequestId: Types.ObjectId;
  prNumber: number;
  repoFullName: string;
  title: string;
  mergeSha: string;
  mergedAt: Date;
  decisionAtMerge: Decision | null;
  riskScoreAtMerge: number | null;
  riskBandAtMerge: RiskBand | null;
  approvedForRelease: boolean;
  approvals: number;
  outcome: ReleaseOutcome;
  outcomeNote: string;
  incidentUrl: string | null;
  outcomeRecordedAt: Date | null;
  outcomeRecordedBy: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const releaseSchema = new Schema<IRelease>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    repositoryId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: {
      type: Schema.Types.ObjectId,
      ref: 'PullRequest',
      required: true,
      unique: true,
    },
    prNumber: { type: Number, required: true },
    repoFullName: { type: String, required: true },
    title: { type: String, required: true },
    mergeSha: { type: String, required: true },
    mergedAt: { type: Date, required: true },
    decisionAtMerge: { type: String, enum: [...DECISIONS, null], default: null },
    riskScoreAtMerge: { type: Number, default: null },
    riskBandAtMerge: { type: String, enum: [...RISK_BANDS, null], default: null },
    approvedForRelease: { type: Boolean, default: false },
    approvals: { type: Number, default: 0 },
    outcome: { type: String, enum: RELEASE_OUTCOMES, default: 'pending' },
    outcomeNote: { type: String, default: '' },
    incidentUrl: { type: String, default: null },
    outcomeRecordedAt: { type: Date, default: null },
    outcomeRecordedBy: { type: String, default: null },
  },
  { timestamps: true },
);
releaseSchema.index({ organizationId: 1, projectId: 1, mergedAt: -1 });
releaseSchema.index({ repositoryId: 1, mergeSha: 1 });
export const Release = getModel('Release', releaseSchema);

// ── Deployment ─────────────────────────────────────────────────────────
export interface IDeployment {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  projectId: Types.ObjectId;
  repositoryId: Types.ObjectId;
  pullRequestId: Types.ObjectId | null;
  releaseId: Types.ObjectId | null;
  provider: 'vercel' | 'github' | 'other';
  environment: string;
  url: string | null;
  state: 'pending' | 'success' | 'failure' | 'error' | 'inactive';
  sha: string;
  externalId: string | null;
  createdAt: Date;
  updatedAt: Date;
}
const deploymentSchema = new Schema<IDeployment>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    projectId: { type: Schema.Types.ObjectId, required: true },
    repositoryId: { type: Schema.Types.ObjectId, required: true },
    pullRequestId: { type: Schema.Types.ObjectId, default: null },
    releaseId: { type: Schema.Types.ObjectId, default: null },
    provider: { type: String, enum: ['vercel', 'github', 'other'], default: 'github' },
    environment: { type: String, required: true },
    url: { type: String, default: null },
    state: {
      type: String,
      enum: ['pending', 'success', 'failure', 'error', 'inactive'],
      default: 'pending',
    },
    sha: { type: String, required: true },
    externalId: { type: String, default: null },
  },
  { timestamps: true },
);
deploymentSchema.index({ repositoryId: 1, sha: 1 });
deploymentSchema.index(
  { repositoryId: 1, externalId: 1 },
  { unique: true, partialFilterExpression: { externalId: { $type: 'string' } } },
);
export const Deployment = getModel('Deployment', deploymentSchema);

// ── AuditLog (append-only, hash-chained per organisation) ──────────────
export interface IAuditLog {
  _id: Types.ObjectId;
  organizationId: Types.ObjectId;
  /** Monotonic per organisation; the unique index (organizationId, seq) serialises writers. */
  seq: number;
  action: string;
  actor: {
    type: 'user' | 'system' | 'api_key' | 'webhook';
    id: string | null;
    name: string | null;
  };
  target: { type: string; id: string | null };
  metadata: Record<string, unknown>;
  ip: string | null;
  /** hash = sha256(prevHash + canonicalJson(entry)). Editing any entry breaks every later hash. */
  prevHash: string;
  hash: string;
  createdAt: Date;
  /** Names something that is recorded only once, such as one decision. Not part of the hash. */
  dedupeKey?: string;
}
const auditLogSchema = new Schema<IAuditLog>(
  {
    organizationId: { type: Schema.Types.ObjectId, required: true },
    seq: { type: Number, required: true },
    action: { type: String, required: true },
    actor: { type: Schema.Types.Mixed, required: true },
    target: { type: Schema.Types.Mixed, required: true },
    metadata: { type: Schema.Types.Mixed, default: {} },
    ip: { type: String, default: null },
    prevHash: { type: String, required: true },
    hash: { type: String, required: true },
    createdAt: { type: Date, required: true },
    dedupeKey: { type: String },
  },
  { minimize: false },
);
auditLogSchema.index({ organizationId: 1, seq: 1 }, { unique: true });
// Entries without a key, the older ones included, are not in this index.
auditLogSchema.index(
  { organizationId: 1, dedupeKey: 1 },
  { unique: true, partialFilterExpression: { dedupeKey: { $type: 'string' } } },
);
auditLogSchema.index({ organizationId: 1, action: 1, createdAt: -1 });
auditLogSchema.index({ organizationId: 1, 'target.type': 1, 'target.id': 1 });

const appendOnly = () => {
  throw new Error('audit log is append-only');
};
for (const op of [
  'updateOne',
  'updateMany',
  'findOneAndUpdate',
  'replaceOne',
  'deleteOne',
  'deleteMany',
  'findOneAndDelete',
] as const) {
  auditLogSchema.pre(op, appendOnly);
}
export const AuditLog = getModel('AuditLog', auditLogSchema);

export const AUDIT_GENESIS_HASH = '0'.repeat(64);
