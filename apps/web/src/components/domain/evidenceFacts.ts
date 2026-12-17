import { formatNumber, pluralize } from '@/lib/format';
import { contractFacts, isUnreadable } from './evidence/contractFacts';
import {
  code,
  oneLine,
  placesFact,
  placesText,
  some,
  type Draft,
  type EvidenceFact,
} from './evidence/factWords';
import { readDetails } from './evidence/readDetails';
import type {
  CommandReading,
  EnvironmentReading,
  EvidenceInput,
  EvidenceReading,
  ImpactReading,
  MigrationOperation,
  MigrationReading,
  MigrationStepRun,
  PreviewReading,
  ScanReading,
  SchemaReading,
} from './evidence/readings';

export type { EvidenceFact } from './evidence/factWords';

/**
 * The two or three facts that matter most about a result, for places without room for its whole
 * summary: who reads the field, what changed, what it was probably renamed to.
 *
 * Empty when the details do not hold any, and also when they cannot explain a result that is not a
 * pass: "All 108 passed" next to a warning would hide the reason instead of giving it.
 * leadSentence(summary) is then the next best thing.
 */
export function evidenceFacts(evidence: EvidenceInput): EvidenceFact[] {
  const reading = readDetails(evidence);
  if (!reading || (evidence.status !== 'passed' && !explains(reading))) return [];
  return factsOf(reading)
    .filter((fact) => fact !== null)
    .slice(0, 3);
}

/** The first sentence. Dots inside of paths, numbers and code do not end one. */
export function leadSentence(summary: string): string {
  const end = /[.!?](?=\s+[A-Z0-9(`"“])/.exec(summary);
  return end ? summary.slice(0, end.index + 1) : summary;
}

function factsOf(reading: EvidenceReading): Draft[] {
  switch (reading.kind) {
    case 'contract':
      return contractFacts(reading);
    case 'command':
      return commandFacts(reading);
    case 'migration':
      return migrationFacts(reading);
    case 'schema':
      return schemaFacts(reading);
    case 'environment':
      return environmentFacts(reading);
    case 'preview':
      return previewFacts(reading);
    case 'scan':
      return scanFacts(reading);
    case 'impact':
      return impactFacts(reading);
  }
}

/** Whether the details show what is wrong, and not only what was looked at. */
function explains(r: EvidenceReading): boolean {
  switch (r.kind) {
    case 'contract':
      return (
        r.about !== 'fields' ||
        r.findings.length + r.missing.length + r.retyped.length + r.removed.length > 0 ||
        isUnreadable(r.after)
      );
    case 'command':
      // A count alone only repeats the title; the summary says what broke.
      return r.failures.length > 0 || firstError(r) !== null;
    case 'migration':
      return r.operations.length > 0 && (r.runs !== null || r.findings.length > 0);
    case 'schema':
      return r.risks.length > 0;
    case 'environment':
      return (
        !r.compared ||
        r.declaration === 'none' ||
        r.variables.some((v) => v.definedIn.length < r.environments.length)
      );
    case 'preview':
      return r.routes.some((route) => route.status !== null && !isAsDeclared(route));
    case 'scan':
      return r.findings.length > 0;
    case 'impact':
      return (
        r.unreadRepository !== null ||
        r.gaps.length + r.untracedFiles.length + r.partlyLoaded.length > 0
      );
  }
}

// ── one function per kind ──

/** A compiler names its first mistake in the output and nowhere else. */
function firstError({ exitCode, log }: CommandReading): string | null {
  if (!exitCode || !log) return null;
  const line = log.split(/\r?\n/).find((l) => /\berror\b/i.test(l) && !/^\s*npm /i.test(l));
  return line ? oneLine(line) : null;
}

function commandFacts(c: CommandReading): Draft[] {
  const { tests, failures, exitCode } = c;
  const [first] = failures;
  const counted: Draft = tests && {
    label: 'Tests',
    value:
      tests.failed > 0
        ? `${formatNumber(tests.failed)} of ${formatNumber(tests.total)} failed`
        : tests.passed === tests.total
          ? `All ${formatNumber(tests.total)} passed`
          : `${formatNumber(tests.passed)} of ${formatNumber(tests.total)} passed, ${formatNumber(tests.skipped)} skipped`,
  };
  if (first)
    return [
      counted,
      { label: 'First failure', value: oneLine(first.name) },
      first.message
        ? code('Message', oneLine(first.message))
        : first.place && placesFact('Failed', [first.place]),
    ];
  return [
    counted,
    code('First error', firstError(c) ?? ''),
    code('Command', c.command ?? ''),
    // Counted tests say how the command went. Without them the exit code is all there is.
    counted && exitCode === 0
      ? null
      : { label: 'Exit code', value: exitCode === null ? 'None' : String(exitCode) },
  ];
}

const OPERATION: Record<string, string> = {
  renameField: 'Renames',
  sqlRenameColumn: 'Renames',
  renameCollection: 'Renames',
  dropField: 'Removes',
  sqlDropColumn: 'Removes',
  dropCollection: 'Removes',
  sqlDropTable: 'Removes',
  dropIndex: 'Removes an index on',
  addField: 'Adds',
  sqlAddColumn: 'Adds',
  createCollection: 'Creates',
  sqlCreateTable: 'Creates',
  createIndex: 'Creates an index on',
  changeType: 'Changes the type of',
  sqlAlterColumnType: 'Changes the type of',
  updateData: 'Updates data in',
};

/** What an operation does, and what it does it to. The target is empty when the code hides it. */
export function operationWords(o: MigrationOperation): { verb: string; target: string } {
  const verb = OPERATION[o.kind];
  if (!verb) return { verb: 'Does something that could not be read', target: '' };
  const target = [o.collection, o.field].filter(Boolean).join('.');
  return { verb, target: target && o.to ? `${target} → ${o.to}` : target };
}

function migrationFacts(m: MigrationReading): Draft[] {
  const main = m.operations.find((o) => o.destructive) ?? m.operations[0];
  const words = main ? operationWords(main) : { verb: 'Not known', target: '' };
  const operation = words.target
    ? code(words.verb, words.target)
    : { label: 'Effect', value: words.verb };
  if (m.runs)
    return [
      operation,
      { label: 'Up', value: stepWords(m.runs.up) },
      { label: 'Down', value: m.hasDown === false ? 'Does not exist' : stepWords(m.runs.down) },
    ];
  const uses = m.findings.flatMap((f) => f.uses.map((use) => use.place));
  return [
    operation,
    placesFact('Still used', uses) ??
      (main?.destructive ? { label: 'Use in connected code', value: 'None found' } : null),
    m.hasDown === null
      ? null
      : { label: 'Way back', value: m.hasDown ? 'Has a down step' : 'No down step' },
  ];
}

const STEP_RESULT: Partial<Record<MigrationStepRun['status'], string>> = {
  passed: 'Passed',
  failed: 'Failed',
  warning: 'Passed with a warning',
};

function stepWords(run: MigrationStepRun | null): string {
  if (!run) return 'Not run';
  const result = STEP_RESULT[run.status];
  if (!result) return 'No clear result';
  if (run.mismatches) return `${result}, ${pluralize(run.mismatches, 'document')} not restored`;
  return run.documents ? `${result} on ${pluralize(run.documents, 'document')}` : result;
}

function schemaFacts(s: SchemaReading): Draft[] {
  const coverage = new Set(s.risks.map((r) => r.migration));
  const migration = coverage.has('none')
    ? 'None for this change'
    : coverage.has('not_visible')
      ? 'Does not show whether it covers this'
      : coverage.has('covered')
        ? 'Covers this change'
        : null;
  return [
    code('Removed', some(s.removed)),
    code('Added', some(s.added)),
    migration ? { label: 'Migration', value: migration } : null,
    code('Collection', s.collection ?? ''),
  ];
}

function environmentFacts(e: EnvironmentReading): Draft[] {
  const names = e.variables.map((v) => v.name);
  const subject = e.declaration === 'none' ? 'Not declared' : e.compared ? 'Variable' : null;
  const missing = e.environments.flatMap((name) => {
    const gone = e.variables.filter((v) => !v.definedIn.includes(name)).map((v) => v.name);
    return gone.length > 0 ? [{ name, gone }] : [];
  });
  if (names.length > 1 && missing.length > 0)
    return missing.map((m) => code(`Missing in ${m.name}`, some(m.gone)));
  return [
    code(subject ?? 'Not compared', some(names)),
    missing.length > 0
      ? { label: 'Missing in', value: some(missing.map((m) => m.name)) }
      : e.compared
        ? { label: 'Set in', value: some(e.environments) }
        : null,
    placesFact('Used', e.references),
  ];
}

type Route = PreviewReading['routes'][number];
const isAsDeclared = (r: Route) =>
  r.status !== null && r.status === r.expected && r.missingKeys.length === 0 && !r.error;

function previewFacts({ routes, deployment }: PreviewReading): Draft[] {
  const wrong = routes.filter((r) => r.status !== null && r.status !== r.expected);
  const silent = routes.filter((r) => r.status === null);
  const good = routes.filter(isAsDeclared).length;
  const answers = wrong.map(
    (r) => `${r.path}: ${r.status} instead of ${r.expected ?? 'the declared status'}`,
  );
  return [
    code('Wrong answer', some(answers, 2)),
    code('Missing in the answer', some(routes.flatMap((r) => r.missingKeys))),
    code('No answer', some(silent.map((r) => r.path))),
    routes.length > 0
      ? { label: 'As declared', value: `${good} of ${pluralize(routes.length, 'route')}` }
      : null,
    code('Preview', deployment?.replace(/^https?:\/\//, '') ?? ''),
  ];
}

function scanFacts(s: ScanReading): Draft[] {
  const [first] = s.findings;
  const searched: Draft =
    s.scannedFiles === null
      ? null
      : { label: 'Searched', value: pluralize(s.scannedFiles, 'changed file') };
  if (!first) return [searched, { label: 'Found', value: 'Nothing' }];
  const what = oneLine(leadSentence(first.message));
  if (s.about === 'rules')
    return [
      { label: 'Weaker rules', value: formatNumber(s.findings.length) },
      { label: 'First change', value: what },
    ];
  const places = s.findings.flatMap((f) => f.place ?? []);
  return [{ label: 'Found', value: what }, code('Where', placesText(places)), searched];
}

function impactFacts(i: ImpactReading): Draft[] {
  if (i.unreadRepository) return [code('Could not be read', i.unreadRepository)];
  const others = i.affected
    ? `${formatNumber(i.affected)} more ${i.affected === 1 ? 'depends' : 'depend'}`
    : 'nothing else depends';
  return [
    code('Not traced', some(i.untracedFiles)),
    placesFact(
      'Could not be read',
      i.gaps.map((gap) => gap.place),
    ),
    code('Only partly loaded', some(i.partlyLoaded)),
    i.changed === null
      ? null
      : {
          label: 'Reach',
          value: `${pluralize(i.changed, 'part')} changed, ${others} on ${i.changed === 1 ? 'it' : 'them'}`,
        },
    code('Crosses over', some(i.crossedThrough)),
  ];
}
