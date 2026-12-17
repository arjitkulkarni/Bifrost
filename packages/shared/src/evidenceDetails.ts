/**
 * Shape of `details` for evidence that is produced outside the engine.
 *
 * `EvidenceDraft.details` is an open record, because every check has something else to say. These
 * types fix what the runner, the preview check and the secret scan store, so that the API that
 * writes them and the web app that renders them cannot drift apart.
 */

/** Evidence with `executor: 'runner'`: a command that was executed for the commit. */
export interface RunnerEvidenceDetails {
  command: string;
  /** Null when the process did not end by itself (timeout, kill) or never started. */
  exitCode: number | null;
  /** Test counts. Absent when the output did not allow counting. */
  total?: number;
  passed?: number;
  failed?: number;
  skipped?: number;
  failures?: Array<{ file: string; line?: number; name: string; message: string }>;
  logExcerpt?: string;
}

/** Evidence of category `preview`: requests that were sent to a deployment of the commit. */
export interface PreviewEvidenceDetails {
  /** Address of the deployment; null while none has been reported. */
  deployment: string | null;
  routes: Array<{
    path: string;
    expectStatus: number;
    /** Null when the request was not sent or got no answer. */
    status: number | null;
    durationMs: number | null;
    /** Declared JSON keys the answer did not contain. */
    missingKeys?: string[];
    error?: string;
  }>;
}

/** Evidence of category `security`. A finding names the place and the rule, never the value. */
export interface SecurityEvidenceDetails {
  scannedFiles: number;
  findings: Array<{ file: string; line: number; rule: string; message: string }>;
}
