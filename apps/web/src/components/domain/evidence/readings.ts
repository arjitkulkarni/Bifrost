import type { EvidenceRecordDTO, EvidenceStatus } from '@bifrost/shared';

/** What the screens know about the `details` of each kind of evidence, once they were read. */

export type EvidenceInput = Pick<
  EvidenceRecordDTO,
  'category' | 'executor' | 'status' | 'details'
> & { key?: string };

export interface Place {
  repoKey: string | null;
  file: string;
  line: number | null;
}

/** A field the caller relies on and the response does not have. */
export interface MissingField {
  field: string;
  /** `read` in code, required by the `declared_type` of the caller, or the `response` as a whole. */
  basis: 'read' | 'declared_type' | 'response';
  status: EvidenceStatus;
  places: Place[];
}

export interface ContractReading {
  kind: 'contract';
  endpoint: string | null;
  /** What the record is about: a comparison of fields, or a call without a counterpart to compare. */
  about: 'fields' | 'removed_endpoint' | 'unclear_endpoint' | 'unserved_call';
  producer: Place | null;
  /** The call itself, where the record names it. The fields may be read in other files. */
  consumer: Place | null;
  before: string | null;
  after: string | null;
  missing: MissingField[];
  removed: string[];
  added: string[];
  retyped: Array<{ field: string; from: string; to: string }>;
  renames: Array<{ from: string; to: string }>;
  callers: Array<{ place: Place; reads: string[]; code: string | null }>;
  findings: Array<{
    status: EvidenceStatus;
    field: string | null;
    text: string;
    places: Place[];
  }>;
  /** Endpoints an unclear call could mean, and methods an unserved path answers to. */
  candidates: string[];
  methods: string[];
  /** The call and the endpoint were matched by path alone. */
  inferred: boolean;
}

export interface CommandReading {
  kind: 'command';
  command: string | null;
  exitCode: number | null;
  tests: { total: number; passed: number; failed: number; skipped: number } | null;
  failures: Array<{ name: string; place: Place | null; message: string | null }>;
  log: string | null;
}

export interface MigrationOperation {
  kind: string;
  collection: string | null;
  field: string | null;
  to: string | null;
  destructive: boolean;
  line: number | null;
}

export interface MigrationStepRun {
  status: EvidenceStatus;
  documents: number | null;
  durationMs: number | null;
  mismatches: number | null;
}

export interface MigrationReading {
  kind: 'migration';
  file: string | null;
  change: string | null;
  operations: MigrationOperation[];
  operationsTotal: number;
  /** Null when the file does not show it. */
  hasDown: boolean | null;
  findings: Array<{
    rule: string | null;
    status: EvidenceStatus;
    message: string;
    /** Code that uses what the migration changes. */
    uses: Array<{ place: Place; how: string | null; inferred: boolean }>;
    usesTotal: number;
  }>;
  findingsTotal: number;
  /** Only for a migration that was really executed. */
  runs: { up: MigrationStepRun | null; down: MigrationStepRun | null } | null;
}

export interface SchemaReading {
  kind: 'schema';
  model: string | null;
  collection: string | null;
  previousCollection: string | null;
  change: string | null;
  added: string[];
  removed: string[];
  risks: Array<{ message: string; migration: 'covered' | 'not_visible' | 'none' | null }>;
}

export interface EnvironmentReading {
  kind: 'environment';
  /** One row per variable: in which environments it has a value. */
  variables: Array<{ name: string; definedIn: string[] }>;
  environments: string[];
  /** Environments whose names come from bifrost.config.json and not from where the code runs. */
  fromManifest: string[];
  /** Nothing was compared, because no environment told which names it has. */
  compared: boolean;
  declaration: 'required' | 'optional' | 'none' | null;
  references: Place[];
  referencesTotal: number;
}

export interface PreviewReading {
  kind: 'preview';
  deployment: string | null;
  routes: Array<{
    path: string;
    expected: number | null;
    status: number | null;
    durationMs: number | null;
    missingKeys: string[];
    error: string | null;
  }>;
}

export interface ScanReading {
  kind: 'scan';
  /** `rules`: changes to bifrost.config.json that let more through than before. */
  about: 'files' | 'rules';
  scannedFiles: number | null;
  findings: Array<{ place: Place | null; rule: string | null; message: string }>;
}

export interface ImpactReading {
  kind: 'impact';
  changed: number | null;
  affected: number | null;
  repositories: string[];
  crossedThrough: string[];
  gaps: Array<{ place: Place; message: string }>;
  gapsTotal: number;
  untracedFiles: string[];
  untracedTotal: number;
  untracedRoutes: string[];
  partlyLoaded: string[];
  /** The record says that this repository could not be read at all. */
  unreadRepository: string | null;
}

export type EvidenceReading =
  | ContractReading
  | CommandReading
  | MigrationReading
  | SchemaReading
  | EnvironmentReading
  | PreviewReading
  | ScanReading
  | ImpactReading;
