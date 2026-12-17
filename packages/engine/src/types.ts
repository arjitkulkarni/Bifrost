import type {
  BifrostRepoConfig,
  ChangeReason,
  DependencyGraph,
  EvidenceDraft,
  FieldRead,
  HttpMethod,
  ImpactAnalysis,
  Shape,
  SourceLocation,
  ValidationPlan,
} from '@bifrost/shared';

/**
 * Engine-internal model types. The engine is pure: callers hand it file contents and
 * receive models, graphs, evidence drafts and plans. No network, no filesystem, no clock
 * (timestamps are passed in), so every result is reproducible from its inputs.
 */

/** Repository-relative POSIX path → UTF-8 file content. */
export type FileMap = Record<string, string>;

export interface RepoSnapshot {
  /** Stable repository key within a project, conventionally "owner/name". */
  repoKey: string;
  ref: string;
  sha: string;
  files: FileMap;
  /** Set when the provider skipped files (size/count limits, binaries). */
  truncated?: { reason: string; skippedFiles: number };
}

export type FileChangeStatus = 'added' | 'modified' | 'removed' | 'renamed';

export interface FileChange {
  repoKey: string;
  path: string;
  status: FileChangeStatus;
  previousPath?: string;
  additions?: number;
  deletions?: number;
}

export type DiagnosticLevel = 'info' | 'warning' | 'error';

/** Something the extractor could not do with full confidence — surfaced as a limitation. */
export interface Diagnostic {
  level: DiagnosticLevel;
  code:
    | 'unresolved_import'
    | 'dynamic_route'
    | 'dynamic_url'
    | 'parse_error'
    | 'unknown_response_type'
    | 'unknown_consumer_type'
    | 'file_limit'
    | 'config_missing'
    | 'config_invalid'
    | 'unsupported_migration';
  message: string;
  location?: SourceLocation;
}

export interface ImportRef {
  specifier: string;
  /** Repository-relative path when the import resolved to a file in the snapshot. */
  resolvedFile?: string;
  line: number;
}

export interface ModuleInfo {
  repoKey: string;
  file: string;
  /** Component key (from bifrost.config.json) owning this file, if any. */
  componentKey?: string;
  imports: ImportRef[];
  exports: string[];
  isTest: boolean;
}

/** An HTTP endpoint served by a backend (producer side of a contract). */
export interface EndpointInfo {
  repoKey: string;
  componentKey?: string;
  method: HttpMethod;
  /** Normalised path: params become ":param", no trailing slash, e.g. "/api/users/:param". */
  path: string;
  /** Path as written in source, e.g. "/:id". */
  rawPath: string;
  /** Module that declares the route handler. */
  handlerFile: string;
  location: SourceLocation;
  /** Structural type of the JSON body sent by res.json()/res.send(); union of all branches. */
  response?: Shape;
  responseSource: 'declared' | 'inferred' | 'unknown';
  /** Location of the res.json(...) call that produced `response`. */
  responseLocation?: SourceLocation;
  /** Files whose code contributes to the response type (handler + services it calls). */
  responseDependsOn: string[];
  /**
   * Type of the body sent with error statuses, by the handler or by the error middleware of the
   * repository. It is no part of the contract; it explains why a consumer reads `body.error`.
   */
  errorResponse?: Shape;
}

/**
 * A read that the code can do without: `user.fullName ?? user.name`, `const { plan = 'free' } = user`.
 */
export interface ReadFallback extends FieldRead {
  /** Response fields that are used instead. Empty when absence is handled without another field. */
  alternatives: string[][];
}

/**
 * A read that only happens when a flag in the response reports a failure:
 * `body.success ? body.items : body.reason`. It concerns the successful response only when that
 * response has such a flag and field.
 */
export interface FailureRead extends FieldRead {
  /** The HTTP status reports the failure (`!res.ok`), so no successful response is concerned. */
  isHttpError?: boolean;
  /** The field that is the flag; absent when the decision is made in another way. */
  flag?: string[];
}

/** An HTTP call made by a client (consumer side of a contract). */
export interface ConsumerCall {
  repoKey: string;
  componentKey?: string;
  file: string;
  location: SourceLocation;
  method: HttpMethod;
  /** Normalised path, template parts become ":param", base URL identifiers stripped. */
  path: string;
  rawUrl: string;
  /** True when a leading base-URL expression was stripped (match is suffix-based, lower confidence). */
  hadBaseUrlPrefix: boolean;
  /** Response type the consumer declares/expects (generic argument, return annotation, assertion). */
  expected?: Shape;
  expectedTypeName?: string;
  /** Fields of the response the consumer code actually reads. */
  reads: FieldRead[];
  /** The subset of `reads` whose absence the code handles, with what it uses instead. */
  fallbacks?: ReadFallback[];
  /**
   * The subset of `reads` that is only known by the declared type, at places where the response of
   * another request with the same type arrives. They confirm that a field is used, but do not prove
   * that this response needs it.
   */
  sharedReads?: FieldRead[];
  /** Reads that only concern failed requests as far as the code shows. Not part of `reads`. */
  failureReads?: FailureRead[];
  /**
   * Parts of the response that reach code which cannot be followed, or that are read with a
   * computed name. `[]` is the whole response. Which fields below are needed is not known.
   */
  untraced?: string[][];
}

export interface EnvRef {
  key: string;
  repoKey: string;
  componentKey?: string;
  file: string;
  location: SourceLocation;
  kind: 'process.env' | 'import.meta.env';
}

export interface DbModelInfo {
  /** Model name, e.g. "User". */
  name: string;
  /** Collection name (explicit or Mongoose pluralised lower-case). */
  collection: string;
  repoKey: string;
  file: string;
  location: SourceLocation;
  fields: Record<string, { type: string; required: boolean }>;
}

export interface DbAccess {
  collection: string;
  repoKey: string;
  file: string;
  location: SourceLocation;
  mode: 'read' | 'write';
  /** Field names referenced in filters/projections/updates, when statically visible. */
  fields: string[];
}

export type MigrationOperationKind =
  | 'renameField'
  | 'dropField'
  | 'addField'
  | 'dropCollection'
  | 'createCollection'
  | 'renameCollection'
  | 'createIndex'
  | 'dropIndex'
  | 'changeType'
  | 'updateData'
  | 'sqlCreateTable'
  | 'sqlDropTable'
  | 'sqlAddColumn'
  | 'sqlDropColumn'
  | 'sqlRenameColumn'
  | 'sqlAlterColumnType'
  | 'unknown';

export interface MigrationOperation {
  kind: MigrationOperationKind;
  collection?: string;
  field?: string;
  /** New name for renames, new type for type changes. */
  to?: string;
  destructive: boolean;
  line: number;
  detail?: string;
}

export interface MigrationInfo {
  repoKey: string;
  file: string;
  location: SourceLocation;
  operations: MigrationOperation[];
  /** True when a reversible `down` exists (JS migrations) or a paired down file exists (SQL). */
  hasDown: boolean;
}

export interface TestFileInfo {
  repoKey: string;
  file: string;
  componentKey?: string;
  /** Repository-relative files imported (transitively one level) by the test. */
  importedFiles: string[];
}

/** Everything the engine knows about one repository at one commit. */
export interface RepoModel {
  repoKey: string;
  sha: string;
  config: BifrostRepoConfig | null;
  modules: ModuleInfo[];
  endpoints: EndpointInfo[];
  consumers: ConsumerCall[];
  envRefs: EnvRef[];
  dbModels: DbModelInfo[];
  dbAccesses: DbAccess[];
  migrations: MigrationInfo[];
  tests: TestFileInfo[];
  diagnostics: Diagnostic[];
}

/** A producer/consumer pairing used for contract checks and `consumes` edges. */
export interface ContractLink {
  endpointKey: string; // `${repoKey} ${method} ${path}`
  consumerRepoKey: string;
  consumerFile: string;
  consumerLine: number;
  confidence: 'static' | 'inferred';
}

export interface ChangeAnalysisInput {
  /** All project repositories at the PR base (the PR repo at its base sha, others at default branch). */
  base: RepoModel[];
  /** Same set with the PR repository replaced by its head. */
  head: RepoModel[];
  /** Files changed by the pull request. */
  changes: FileChange[];
  /** Repository that the pull request belongs to. */
  prRepoKey: string;
  baseSha: string;
  headSha: string;
  /** Environment variable names available per repoKey + environment (from Vercel or manifest). */
  environmentKeys?: Record<string, Record<string, string[]>>;
  /** Whether preview checks can run (a preview provider is configured for the PR repo). */
  previewConfigured: boolean;
}

export interface ChangeAnalysisResult {
  /** Graph of the head state across all repositories. */
  graph: DependencyGraph;
  impact: ImpactAnalysis;
  /** Evidence produced without executing code: contracts, migrations (static), env, impact. */
  staticEvidence: EvidenceDraft[];
  plan: ValidationPlan;
  /** Producer contract changes base → head, for the UI. */
  contractChanges: ContractChange[];
  limitations: string[];
}

export interface ContractChange {
  endpointKey: string;
  repoKey: string;
  method: HttpMethod;
  path: string;
  change: 'added' | 'removed' | 'modified';
  removedFields: string[];
  addedFields: string[];
  typeChanges: Array<{ field: string; from: string; to: string }>;
  /** Heuristic rename detection: a removed and an added sibling field with the same type. */
  possibleRenames: Array<{ from: string; to: string }>;
  location?: SourceLocation;
}

export type { ChangeReason };
