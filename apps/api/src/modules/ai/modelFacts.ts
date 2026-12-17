import type { EvidenceCategory } from '@bifrost/shared';
import {
  contractDetails,
  environmentDetails,
  migrationDetails,
  previewDetails,
  runnerDetails,
  securityDetails,
} from './explain/details';
import { failureMessage, tellingLine } from './explain/runs';
import type { Place } from './explain/words';
import type { EvidenceFact } from './facts';
import { dataText } from './safeText';

/**
 * The details of one piece of evidence in the form the language model gets them: short, without
 * source code, and with the same names in every category. Details this version does not know are
 * left out, because nobody has checked what is in them. Title and summary are there in any case.
 */

const MAX_ITEMS = 8;

type Entry = Record<string, unknown>;

export const placeText = ({ repoKey, file, line }: Place): string =>
  dataText(`${repoKey} ${file}${line === undefined ? '' : `:${line}`}`, 300);

const name = (value: string): string => dataText(value, 160);
const names = (values: readonly string[]): string[] => values.slice(0, MAX_ITEMS).map(name);

/** How many more there are than the model gets to see. Nothing is cut without saying so. */
const rest = (key: string, all: readonly unknown[], max = MAX_ITEMS): Entry =>
  all.length > max ? { [key]: all.length - max } : {};

/** Leaves out what is empty, so that the document says only what is known. */
const compact = (entry: Entry): Entry =>
  Object.fromEntries(
    Object.entries(entry).filter(
      ([, value]) =>
        value !== undefined && value !== null && !(Array.isArray(value) && value.length === 0),
    ),
  );

function contractFacts(raw: unknown): Entry | null {
  const { data } = contractDetails.safeParse(raw);
  if (!data) return null;
  return compact({
    endpoint: name(data.endpoint),
    change: data.change && name(data.change),
    served_by: data.producer && placeText(data.producer),
    called_at: data.consumer && placeText(data.consumer),
    removed_fields: names(data.removedFields),
    ...rest('more_removed_fields', data.removedFields),
    fields_read_but_not_returned: data.missingReads.slice(0, MAX_ITEMS).map((read) =>
      compact({
        field: name(read.field),
        // A field that is only declared in a type may never be used.
        known_from: read.basis === 'declared_type' ? 'a declared type, no use was found' : 'code',
        read_at: read.locations.slice(0, MAX_ITEMS).map(placeText),
        ...rest('more_places', read.locations),
      }),
    ),
    ...rest('more_fields_read', data.missingReads),
    type_changes: data.typeChanges.slice(0, MAX_ITEMS).map((change) => ({
      field: name(change.field),
      from: name(change.from),
      to: name(change.to),
    })),
    looks_renamed: data.possibleRenames.slice(0, MAX_ITEMS).map((rename) => ({
      from: name(rename.from),
      to: name(rename.to),
    })),
    possible_endpoints: names(data.candidates),
    methods_served_at_this_path: names(data.servedMethods),
    call_matched:
      data.confidence === 'inferred' ? 'by its path only, the base address is not known' : null,
  });
}

function migrationFacts(raw: unknown): Entry | null {
  const { data } = migrationDetails.safeParse(raw);
  if (!data) return null;
  return compact({
    file: name(data.file),
    steps: data.operations.slice(0, MAX_ITEMS).map((step) =>
      compact({
        does: name(step.kind),
        collection: step.collection && name(step.collection),
        field: step.field && name(step.field),
        to: step.to && name(step.to),
        line: step.line,
      }),
    ),
    ...rest('more_steps', data.operations),
    problems: data.findings.slice(0, MAX_ITEMS).map((finding) =>
      compact({
        problem: dataText(finding.message, 400),
        data_used_at: finding.references.slice(0, MAX_ITEMS).map(placeText),
        ...rest('more_places', finding.references),
      }),
    ),
    ...rest('more_problems', data.findings),
  });
}

function runnerFacts(raw: unknown): Entry | null {
  const { data } = runnerDetails.safeParse(raw);
  if (!data) return null;
  const line = data.failures.length === 0 && data.exitCode !== 0 ? tellingLine(data) : null;
  return compact({
    command: dataText(data.command, 200),
    exit_code: data.exitCode ?? 'none, the program was stopped or never started',
    tests_run: data.total,
    tests_failed: data.failed,
    failures: data.failures.slice(0, MAX_ITEMS).map((failure) =>
      compact({
        name: name(failure.name),
        at: failure.file && name(failure.line ? `${failure.file}:${failure.line}` : failure.file),
        message: failureMessage(failure.message, 300) || null,
      }),
    ),
    ...rest('more_failures', data.failures),
    line_of_output: line,
  });
}

function environmentFacts(raw: unknown): Entry | null {
  const { data } = environmentDetails.safeParse(raw);
  if (!data) return null;
  return compact({
    variable: name(data.variable),
    declaration: name(data.declaration),
    missing_in: names(data.missingIn),
    used_at: data.references
      .slice(0, MAX_ITEMS)
      .map((r) => name(r.line === undefined ? r.file : `${r.file}:${r.line}`)),
    ...rest('more_uses', data.references),
  });
}

function previewFacts(raw: unknown): Entry | null {
  const { data } = previewDetails.safeParse(raw);
  if (!data) return null;
  return compact({
    routes: data.routes.slice(0, MAX_ITEMS).map((route) =>
      compact({
        path: name(route.path),
        expected_status: route.expectStatus,
        status: route.status ?? 'no answer',
        missing_keys: names(route.missingKeys),
        error: route.error && dataText(route.error, 200),
      }),
    ),
    ...rest('more_routes', data.routes),
  });
}

function securityFacts(raw: unknown): Entry | null {
  const { data } = securityDetails.safeParse(raw);
  if (!data) return null;
  return compact({
    found: data.findings.slice(0, MAX_ITEMS).map((finding) => ({
      what: dataText(finding.message, 200),
      at: name(finding.line === undefined ? finding.file : `${finding.file}:${finding.line}`),
    })),
    ...rest('more_found', data.findings),
  });
}

const READERS: Partial<Record<EvidenceCategory, (raw: unknown) => Entry | null>> = {
  api_contract: contractFacts,
  database_migration: migrationFacts,
  environment: environmentFacts,
  preview: previewFacts,
  security: securityFacts,
};

export function factsFor({ executor, category, details }: EvidenceFact): Entry | null {
  const entry = executor === 'runner' ? runnerFacts(details) : READERS[category]?.(details);
  return entry && Object.keys(entry).length > 0 ? entry : null;
}
