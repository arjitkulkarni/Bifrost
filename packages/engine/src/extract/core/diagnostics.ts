import type { Diagnostic, DiagnosticLevel } from '../../types';
import type { SourceLocation } from '@bifrost/shared';
import { compareLocations, compareText } from './order';

/**
 * Collects everything the extractor could not establish. Diagnostics become limitations in the
 * report, so each message must be readable on its own and each problem must be listed once.
 */
export class DiagnosticSink {
  private readonly seen = new Map<string, Diagnostic>();

  add(
    level: DiagnosticLevel,
    code: Diagnostic['code'],
    message: string,
    location?: SourceLocation,
  ): void {
    const key = `${code}|${message}|${location ? `${location.file}:${location.line}:${location.column ?? 0}` : ''}`;
    if (this.seen.has(key)) return;
    this.seen.set(key, { level, code, message, ...(location ? { location } : {}) });
  }

  /** Stable order: by code, then place, then text. */
  list(): Diagnostic[] {
    return [...this.seen.values()].sort(
      (a, b) =>
        compareText(a.code, b.code) ||
        compareLocations(a.location, b.location) ||
        compareText(a.message, b.message),
    );
  }
}
