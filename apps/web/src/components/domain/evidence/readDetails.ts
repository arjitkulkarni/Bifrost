import type { EvidenceStatus } from '@bifrost/shared';
import type {
  EvidenceInput,
  Place,
  MissingField,
  ContractReading,
  CommandReading,
  MigrationOperation,
  MigrationStepRun,
  MigrationReading,
  SchemaReading,
  EnvironmentReading,
  PreviewReading,
  ScanReading,
  ImpactReading,
  EvidenceReading,
} from './readings';

/**
 * Reads the `details` of a piece of evidence.
 *
 * The contract leaves them open, because every check has something else to say: the engine, the
 * runner, the preview check and the sample workspace each store their own shape, records of an
 * older version have another one, and a value that was missing comes back as null. So nothing in
 * here trusts a field. It takes what it can use and leaves the rest out, and it never throws.
 */

type Raw = Record<string, unknown>;
const isRaw = (value: unknown): value is Raw =>
  typeof value === 'object' && value !== null && !Array.isArray(value);
const raw = (value: unknown): Raw => (isRaw(value) ? value : {});
const text = (value: unknown): string | null =>
  typeof value === 'string' && value.trim() !== '' ? value : null;
const number = (value: unknown): number | null =>
  typeof value === 'number' && Number.isFinite(value) ? value : null;
const list = <T>(value: unknown, read: (item: Raw) => T | null): T[] =>
  Array.isArray(value) ? value.flatMap((item) => (isRaw(item) ? (read(item) ?? []) : [])) : [];
const texts = (value: unknown): string[] =>
  Array.isArray(value) ? value.flatMap((item) => text(item) ?? []) : [];

const STATUSES: ReadonlySet<unknown> = new Set<EvidenceStatus>([
  'passed',
  'failed',
  'warning',
  'not_run',
  'skipped',
  'unknown',
]);
/** An unreadable status is unknown: it must never turn into a pass. */
const status = (value: unknown): EvidenceStatus =>
  STATUSES.has(value) ? (value as EvidenceStatus) : 'unknown';

const oneOf = <T extends string>(value: unknown, allowed: readonly T[]): T | null =>
  allowed.find((option) => option === value) ?? null;

function place(value: unknown): Place | null {
  const { repoKey, file, line } = raw(value);
  const path = text(file);
  return path ? { repoKey: text(repoKey), file: path, line: number(line) || null } : null;
}

/** Two reads on one line are one place for a reader. */
function places(value: unknown): Place[] {
  const seen = new Set<string>();
  return list(value, place).filter((p) => {
    const id = `${p.repoKey} ${p.file} ${p.line}`;
    return !seen.has(id) && seen.add(id);
  });
}

const lastPart = (path: string) => path.split('.').pop() ?? path;

function contract(d: Raw): ContractReading {
  const removed = texts(d.removedFields);
  const callers = list(d.consumers, (c) => {
    const at = place(c);
    const reads = text(c.reads)?.split(/,\s*/) ?? [];
    return at ? { place: at, reads, code: text(c.code) } : null;
  });
  const missing = list<MissingField>(d.missingReads, (m) => {
    const field = text(m.field);
    const basis = oneOf(m.basis, ['read', 'declared_type', 'response']) ?? 'read';
    return field ? { field, basis, status: status(m.status), places: places(m.locations) } : null;
  });
  return {
    kind: 'contract',
    endpoint: text(d.endpoint),
    about:
      d.change === 'removed'
        ? 'removed_endpoint'
        : Array.isArray(d.candidates)
          ? 'unclear_endpoint'
          : Array.isArray(d.servedMethods)
            ? 'unserved_call'
            : 'fields',
    producer: place(d.producer),
    consumer: place(d.consumer),
    before: text(d.before),
    after: text(d.after),
    // The sample names the expression that reads, "user.name", and no list of missing fields.
    missing: Array.isArray(d.missingReads)
      ? missing
      : removed.flatMap<MissingField>((field) => {
          const at = callers.filter((c) => c.reads.some((r) => lastPart(r) === lastPart(field)));
          return at.length > 0
            ? [{ field, basis: 'read', status: 'failed', places: at.map((c) => c.place) }]
            : [];
        }),
    removed,
    added: texts(d.addedFields),
    retyped: list(d.typeChanges, (c) => {
      const [field, from, to] = [text(c.field), text(c.from), text(c.to)];
      return field && from && to ? { field, from, to } : null;
    }),
    renames: list(d.possibleRenames, (r) => {
      const [from, to] = [text(r.from), text(r.to)];
      return from && to ? { from, to } : null;
    }),
    callers,
    findings: list(d.findings, (f) => {
      const message = text(f.text);
      const at = places(f.locations);
      return message
        ? { status: status(f.status), field: text(f.field), text: message, places: at }
        : null;
    }),
    candidates: texts(d.candidates),
    methods: texts(d.servedMethods),
    inferred: d.confidence === 'inferred',
  };
}

function command(d: Raw): CommandReading {
  const [total, passed, failed, skipped] = [d.total, d.passed, d.failed, d.skipped].map(number);
  return {
    kind: 'command',
    command: text(d.command),
    exitCode: number(d.exitCode),
    tests: total
      ? { total, passed: passed ?? 0, failed: failed ?? 0, skipped: skipped ?? 0 }
      : null,
    failures: list(d.failures, (f) => {
      const name = text(f.name);
      return name ? { name, place: place(f), message: text(f.message) } : null;
    }),
    log: text(d.logExcerpt),
  };
}

function stepRun(value: unknown): MigrationStepRun | null {
  if (!isRaw(value)) return null;
  return {
    status: status(value.status),
    documents: number(value.documents),
    durationMs: number(value.durationMs),
    mismatches: number(value.mismatches),
  };
}

function migration(d: Raw): MigrationReading {
  const operations = list<MigrationOperation>(d.operations, (o) => {
    const kind = text(o.kind);
    return kind
      ? {
          kind,
          collection: text(o.collection),
          field: text(o.field),
          to: text(o.to),
          destructive: o.destructive === true,
          line: number(o.line),
        }
      : null;
  });
  const findings = list(d.findings, (f) => {
    const message = text(f.message);
    const uses = list(f.references, (r) => {
      const at = place(r);
      return at ? { place: at, how: text(r.kind), inferred: r.confidence === 'inferred' } : null;
    });
    return message
      ? {
          rule: text(f.rule),
          status: status(f.status),
          message,
          uses,
          usesTotal: Math.max(number(f.referencesTotal) ?? 0, uses.length),
        }
      : null;
  });
  return {
    kind: 'migration',
    file: text(d.file),
    change: text(d.changeKind),
    operations,
    operationsTotal: Math.max(number(d.operationsTotal) ?? 0, operations.length),
    hasDown: typeof d.hasDown === 'boolean' ? d.hasDown : null,
    findings,
    findingsTotal: Math.max(number(d.findingsTotal) ?? 0, findings.length),
    runs: 'up' in d || 'down' in d ? { up: stepRun(d.up), down: stepRun(d.down) } : null,
  };
}

const schema = (d: Raw): SchemaReading => ({
  kind: 'schema',
  model: text(d.model),
  collection: text(d.collection),
  previousCollection: text(d.previousCollection),
  change: text(d.changeKind),
  added: texts(d.addedFields),
  removed: texts(d.removedFields),
  risks: list(d.risks, (r) => {
    const message = text(r.message);
    const covered = oneOf(r.migration, ['covered', 'not_visible', 'none']);
    return message ? { message, migration: covered } : null;
  }),
});

function environment(d: Raw): EnvironmentReading {
  const references = places(d.references);
  const common = {
    kind: 'environment',
    declaration: oneOf(d.declaration, ['required', 'optional', 'none']),
    references,
    referencesTotal: Math.max(number(d.referencesTotal) ?? 0, references.length),
  } as const;
  const variable = text(d.variable);
  if (variable) {
    const known = list(d.environments, (e) => {
      const name = text(e.name);
      return name ? { name, defined: e.defined === true, isListed: e.source === 'manifest' } : null;
    });
    return {
      ...common,
      variables: [{ name: variable, definedIn: known.flatMap((e) => (e.defined ? e.name : [])) }],
      environments: known.map((e) => e.name),
      fromManifest: known.flatMap((e) => (e.isListed ? e.name : [])),
      compared: known.length > 0,
    };
  }
  // The sample compares all variables of a component at once.
  const byName = Object.entries(raw(d.environments)).map(([name, keys]) => ({
    name,
    keys: texts(keys),
  }));
  const names = texts(d.variables).length > 0 ? texts(d.variables) : texts(d.required);
  return {
    ...common,
    variables: names.map((name) => ({
      name,
      definedIn: byName.flatMap((e) => (e.keys.includes(name) ? e.name : [])),
    })),
    environments: byName.map((e) => e.name),
    fromManifest: [],
    compared: byName.length > 0,
  };
}

const preview = (d: Raw): PreviewReading => ({
  kind: 'preview',
  deployment: text(d.deployment),
  routes: list(d.routes, (r) => {
    const path = text(r.path);
    return path
      ? {
          path,
          expected: number(r.expectStatus),
          status: number(r.status),
          durationMs: number(r.durationMs),
          missingKeys: texts(r.missingKeys),
          error: text(r.error),
        }
      : null;
  }),
});

const MANIFEST = 'bifrost.config.json';

function scan(d: Raw, key: string | undefined): ScanReading {
  const findings = list(d.findings, (f) => {
    const message = text(f.message);
    return message ? { place: place(f), rule: text(f.rule), message } : null;
  });
  const isManifest = (p: Place | null) => p?.file === MANIFEST && p.line === 1;
  const rules = key
    ? key.startsWith('manifest:')
    : findings.length > 0 && findings.every((f) => isManifest(f.place));
  return {
    kind: 'scan',
    about: rules ? 'rules' : 'files',
    scannedFiles: number(d.scannedFiles),
    // Two versions of the parsed file were compared, so its "line 1" is not a place to look at.
    findings: rules ? findings.map((f) => ({ ...f, place: null })) : findings,
  };
}

function impact(d: Raw, evidence: EvidenceInput): ImpactReading {
  const gaps = list(d.unresolved, (u) => {
    const at = place(u);
    return at ? { place: at, message: text(u.message) ?? 'This place could not be read.' } : null;
  });
  const untracedFiles = texts(d.untracedFiles);
  const repositories = texts(d.repositories);
  const [changed, affected] = [number(d.changedNodes), number(d.affectedNodes)];
  const isLoad = evidence.key
    ? evidence.key.startsWith('impact:load:')
    : evidence.status === 'unknown' && changed === 0 && !Array.isArray(d.untracedFiles);
  return {
    kind: 'impact',
    changed,
    affected,
    repositories,
    crossedThrough: texts(d.crossedThrough),
    gaps,
    gapsTotal: Math.max(number(d.unresolvedTotal) ?? 0, gaps.length),
    untracedFiles,
    untracedTotal: Math.max(number(d.untracedTotal) ?? 0, untracedFiles.length),
    untracedRoutes: texts(d.untracedRoutes),
    partlyLoaded: texts(d.partlyLoaded),
    unreadRepository: isLoad ? (repositories[0] ?? null) : null,
  };
}

/**
 * The category is not enough to choose: a runner reports migrations, and the review of a schema is
 * filed under migrations too. So the executor comes first, then what the details contain.
 * Null when they hold nothing that is known here.
 */
export function readDetails(evidence: EvidenceInput): EvidenceReading | null {
  const d = raw(evidence.details);
  const { category, executor, key } = evidence;
  // The sample runs its migrations with a runner and reports them step by step.
  if (category === 'database_migration' && Array.isArray(d.operations)) return migration(d);
  if (executor === 'runner' || 'exitCode' in d) return 'command' in d ? command(d) : null;
  if (executor === 'preview' || Array.isArray(d.routes))
    return Array.isArray(d.routes) ? preview(d) : null;
  switch (category) {
    case 'api_contract':
      return 'endpoint' in d ? contract(d) : null;
    case 'database_migration':
      return 'model' in d || 'collection' in d ? schema(d) : null;
    case 'environment': {
      const reading = environment(d);
      return reading.variables.length > 0 ? reading : null;
    }
    case 'security':
      return Array.isArray(d.findings) ? scan(d, key) : null;
    case 'impact':
      return 'changedNodes' in d ? impact(d, evidence) : null;
    default:
      return null;
  }
}
