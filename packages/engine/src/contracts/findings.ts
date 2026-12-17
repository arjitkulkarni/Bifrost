/**
 * What a contract check can conclude about one field of one consumer, and how several conclusions
 * combine into the status of the evidence item.
 */
import type { EvidenceStatus, Severity, SourceLocation } from '@bifrost/shared';
import { compareLocations, compareText } from '../checks/common';

export interface Finding {
  status: 'failed' | 'unknown' | 'warning';
  severity: Severity;
  /** For `unknown`: the gap was opened by this pull request, so the decision must wait for it. */
  required: boolean;
  /** Dot path of the field, or the root marker. */
  field: string;
  /** Whether code reads the field, or only the declared response type asks for it. */
  basis: 'read' | 'declared_type' | 'response';
  /** `missing` fields are listed separately in the evidence details. */
  problem: 'missing' | 'type' | 'other';
  /** One sentence without a final full stop and without locations. */
  text: string;
  /** Places in the consumer that are affected. */
  locations: SourceLocation[];
}

const STATUS_ORDER = ['failed', 'unknown', 'warning'] as const;
const SEVERITY_ORDER = ['critical', 'high', 'medium', 'low', 'info'] as const;

/** Joins equal conclusions from several calls and sorts the most important first. */
export function mergeFindings(findings: readonly Finding[]): Finding[] {
  const merged = new Map<string, Finding>();
  for (const f of findings) {
    const key = JSON.stringify([f.status, f.basis, f.field, f.text]);
    const known = merged.get(key);
    if (known) {
      known.locations.push(...f.locations);
      known.required ||= f.required;
    } else {
      merged.set(key, { ...f, locations: [...f.locations] });
    }
  }
  for (const f of merged.values()) f.locations = uniqueLocations(f.locations);
  return [...merged.values()].sort(
    (a, b) =>
      STATUS_ORDER.indexOf(a.status) - STATUS_ORDER.indexOf(b.status) ||
      Number(b.required) - Number(a.required) ||
      SEVERITY_ORDER.indexOf(a.severity) - SEVERITY_ORDER.indexOf(b.severity) ||
      compareText(a.field, b.field) ||
      compareText(a.text, b.text),
  );
}

export function uniqueLocations(locations: readonly SourceLocation[]): SourceLocation[] {
  const unique = new Map(
    locations.map((l) => [JSON.stringify([l.repoKey, l.file, l.line, l.column]), { ...l }]),
  );
  return [...unique.values()].sort(compareLocations);
}

/** A break outranks a gap, and a gap outranks a hint: a warning must not hide missing proof. */
export function overallResult(findings: readonly Finding[]): {
  status: EvidenceStatus;
  severity: Severity;
  required: boolean;
} {
  const status = STATUS_ORDER.find((s) => findings.some((f) => f.status === s));
  if (status === undefined) return { status: 'passed', severity: 'info', required: true };
  const relevant = findings.filter((f) => f.status === status);
  return {
    status,
    severity: SEVERITY_ORDER.find((s) => relevant.some((f) => f.severity === s)) ?? 'medium',
    required: status === 'failed' || (status === 'unknown' && relevant.some((f) => f.required)),
  };
}
