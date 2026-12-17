import { code, placesFact, some, type Draft } from './factWords';
import type { ContractReading } from './readings';

/** Facts about an endpoint and the code that calls it. */

/** The contract check marks the response as a whole like this. */
const WHOLE_RESPONSE = '(root)';
const BASIS = { read: 'Read', declared_type: 'Declared', response: 'Called' } as const;
/** What the check writes where it could not work out a type. */
export const isUnreadable = (shape: string | null) =>
  shape === 'unknown' || shape === 'not compared';
/** "acme/customer-api GET /api/users" -> "GET /api/users". */
const withoutRepository = (endpointKey: string) => endpointKey.replace(/^\S+\/\S+\s+(?=\S)/, '');

export function contractFacts(c: ContractReading): Draft[] {
  const readers = c.callers.map((caller) => caller.place);
  const used = c.consumer ? placesFact('Called', [c.consumer]) : placesFact('Read', readers);
  const nobody: Draft = { label: 'Known callers', value: 'None in the connected repositories' };
  switch (c.about) {
    case 'removed_endpoint':
      return [
        placesFact('Still called', readers) ?? used ?? nobody,
        c.producer && placesFact('Was served', [c.producer]),
        code('Possible replacement', some(c.renames.map((r) => r.to))),
      ];
    case 'unclear_endpoint':
      return [used, code('Could mean', some(c.candidates.map(withoutRepository)))];
    case 'unserved_call':
      return [
        used,
        code('The path answers to', some(c.methods)) ?? {
          label: 'Served by',
          value: 'No connected repository',
        },
      ];
    case 'fields':
      return (
        missingFacts(c) ?? retypedFacts(c) ?? findingFacts(c) ?? changeFacts(c, used ?? nobody)
      );
  }
}

function missingFacts({ missing, removed, renames }: ContractReading): Draft[] | null {
  const fields = missing.filter((m) => m.field !== WHOLE_RESPONSE);
  const [first] = fields;
  if (!first) return null;
  const isGone = fields.every((m) => removed.includes(m.field));
  const label =
    first.status === 'unknown'
      ? 'May be missing'
      : isGone
        ? 'No longer returned'
        : 'Not in the response';
  return [
    code(label, some(fields.map((m) => m.field))),
    // These places belong to the first field. The others are usually read in the same files.
    placesFact(BASIS[first.basis], first.places),
    code('Possible rename', some(renames.map((r) => `${r.from} → ${r.to}`))),
  ];
}

/** A type that changed where the caller relies on it. */
function retypedFacts({ findings, retyped }: ContractReading): Draft[] | null {
  const hits = retyped.filter((t) => findings.some((f) => f.field === t.field));
  if (hits.length === 0) return null;
  const about = findings.filter((f) => f.field === hits[0]!.field);
  const places = about.flatMap((f) => f.places);
  return [
    code('Type changed', some(hits.map((t) => t.field))),
    code('From and to', `${hits[0]!.from} → ${hits[0]!.to}`),
    // Only a failure is proven by a read. A warning may rest on a declared type alone.
    placesFact(about.some((f) => f.status === 'failed') ? 'Read' : 'Used', places),
  ];
}

/** Everything else the check found fault with, in its own words. */
function findingFacts({ findings }: ContractReading): Draft[] | null {
  const worst = findings.find((f) => f.status === 'failed') ?? findings[0];
  if (!worst) return null;
  return [{ label: 'Found', value: worst.text }, placesFact('Used', worst.places)];
}

function changeFacts(c: ContractReading, used: Draft): Draft[] {
  const read = [...new Set(c.callers.flatMap((caller) => caller.reads))];
  // "items" says nothing next to "items.id".
  const leaves = read.filter((field) => !read.some((other) => other.startsWith(`${field}.`)));
  const inUse = code('Fields in use', some(leaves, 5));
  if (isUnreadable(c.after))
    return [{ label: 'New response', value: 'Could not be read' }, inUse, used];
  const changes = [
    code('Type changed', some(c.retyped.map((t) => `${t.field}: ${t.from} → ${t.to}`))),
    code(inUse ? 'Removed, not read' : 'Removed', some(c.removed)),
    code('Added', some(c.added)),
  ].filter((fact) => fact !== null);
  const isSame = changes.length === 0 && c.before !== null && c.before === c.after;
  return [...changes, isSame ? { label: 'Response', value: 'Unchanged' } : null, inUse, used];
}
