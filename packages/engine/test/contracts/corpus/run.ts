import type { EvidenceDraft, EvidenceStatus } from '@bifrost/shared';
import { checkContracts, diffEndpointContracts } from '../../../src/contracts';
import { extractRepoModel } from '../../../src/extract';
import { buildDependencyGraph } from '../../../src/graph/buildGraph';
import type { FileChange, FileMap, RepoModel } from '../../../src/types';

/**
 * Runs real source code of an API and its consumer through extraction and the contract check.
 *
 * Every pair states the truth as a person would work it out by reading both sides: which fields
 * the consumer reads, and what each pull request does to it. `unknown` is the expected answer
 * wherever the code does not say, and `passed` there would be the worst possible defect.
 */
export interface Change {
  title: string;
  /** Side that the pull request edits; the API unless stated otherwise. */
  side?: 'api' | 'web';
  /** Text replacements per file, whole files, or `null` for a deleted file. */
  edits: Record<string, Array<[from: string, to: string]> | string | null>;
  /** Endpoint that the change is judged for, when it is not the one of the pair. */
  endpoint?: string;
  /** Worst status over the evidence for the endpoint, or `none` when there is none. */
  expect: EvidenceStatus | 'none';
  /** Fields that the failed findings have to name, exactly. */
  fields?: string[];
  /** Files of the consumer that the failed findings have to cite. */
  cites?: string[];
}

export interface Pair {
  name: string;
  api: FileMap;
  /** Omitted when producer and consumer live in one repository. */
  web?: FileMap;
  /** "GET /api/users/:param": the endpoint that `reads` and the changes are about. */
  endpoint: string;
  /**
   * Fields the consumer really reads from this endpoint. Not checked when it cannot be known.
   * Reads that are only known by a type shared with another request are left out.
   */
  reads?: string[];
  changes: Change[];
}

const API_REPO = 'acme/api';
const WEB_REPO = 'acme/web';

const model = (repoKey: string, files: FileMap, sha: string): RepoModel =>
  extractRepoModel({ repoKey, ref: 'main', sha, files });

export interface PairRun {
  base: RepoModel[];
  readsOf(endpoint: string): string[];
  open(change: Change): Outcome;
}

export interface Outcome {
  status: EvidenceStatus | 'none';
  drafts: EvidenceDraft[];
  failedFields: string[];
  citedFiles: string[];
  /** For assertion messages. */
  text: string;
}

const SEVEREST: EvidenceStatus[] = ['failed', 'unknown', 'warning', 'passed'];

export function load(pair: Pair): PairRun {
  const api = model(API_REPO, pair.api, 'a1');
  const web = pair.web && model(WEB_REPO, pair.web, 'b1');
  const base = web ? [api, web] : [api];
  const { links } = buildDependencyGraph(base);
  return {
    base,
    readsOf: (endpoint) => {
      const at = new Set(
        links
          .filter((l) => l.endpointKey === `${API_REPO} ${endpoint}`)
          .map((l) => `${l.consumerRepoKey} ${l.consumerFile}:${l.consumerLine}`),
      );
      const calls = base
        .flatMap((m) => m.consumers)
        .filter((c) => at.has(`${c.repoKey} ${c.file}:${c.location.line}`));
      if (calls.length === 0) throw new Error(`No consumer of ${endpoint} in "${pair.name}"`);
      const ownReads = calls.flatMap((c) => {
        const shared = new Set(c.sharedReads?.map((r) => JSON.stringify(r)));
        return c.reads.filter((r) => !shared.has(JSON.stringify(r)));
      });
      return [...new Set(ownReads.map((r) => r.path.join('.')))].sort();
    },
    open: (change) => {
      const isWeb = change.side === 'web';
      const files = isWeb ? pair.web! : pair.api;
      const edited = model(isWeb ? WEB_REPO : API_REPO, apply(files, change.edits), 'a2');
      const head = !web ? [edited] : isWeb ? [api, edited] : [edited, web];
      const drafts = checkContracts({
        base,
        head,
        baseLinks: links,
        headLinks: buildDependencyGraph(head).links,
        contractChanges: diffEndpointContracts(base, head),
        prRepoKey: isWeb ? WEB_REPO : API_REPO,
        baseSha: 'a1',
        headSha: 'a2',
        changes: Object.entries(change.edits).map(([path, edit]): FileChange => ({
          repoKey: isWeb ? WEB_REPO : API_REPO,
          path,
          status: edit === null ? 'removed' : path in files ? 'modified' : 'added',
        })),
      });
      const label = change.endpoint ?? pair.endpoint;
      return outcomeOf(drafts.filter((d) => d.details.endpoint === label));
    },
  };
}

interface DetailFinding {
  status: string;
  field: string;
  locations: Array<{ repoKey: string; file: string }>;
}

function outcomeOf(drafts: EvidenceDraft[]): Outcome {
  const failed = drafts
    .filter((d) => d.status === 'failed')
    .flatMap((d) => (d.details.findings ?? []) as DetailFinding[])
    .filter((f) => f.status === 'failed');
  return {
    status: SEVEREST.find((s) => drafts.some((d) => d.status === s)) ?? 'none',
    drafts,
    failedFields: [...new Set(failed.map((f) => f.field))].sort(),
    citedFiles: [...new Set(failed.flatMap((f) => f.locations.map((l) => l.file)))].sort(),
    text: drafts.map((d) => `${d.status} ${d.key}\n    ${d.summary}`).join('\n  ') || 'no evidence',
  };
}

function apply(files: FileMap, edits: Change['edits']): FileMap {
  const next = { ...files };
  for (const [path, edit] of Object.entries(edits)) {
    if (edit === null) delete next[path];
    else if (typeof edit === 'string') next[path] = edit;
    else {
      let text = files[path];
      if (text === undefined) throw new Error(`${path} does not exist`);
      for (const [from, to] of edit) {
        if (text.split(from).length !== 2) throw new Error(`"${from}" is not unique in ${path}`);
        text = text.replace(from, () => to);
      }
      next[path] = text;
    }
  }
  return next;
}
