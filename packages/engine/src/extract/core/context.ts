import type ts from 'typescript6';
import type { BifrostRepoConfig } from '@bifrost/shared';
import type { DiagnosticSink } from './diagnostics';
import type { ModuleResolver } from './modules';
import type { AnalysisProgram, SourceUnit } from './program';
import type { References } from './references';
import type { SyntaxIndex } from './syntaxIndex';
import type { ValueResolver } from './values';

/** Everything the individual extractors share for one snapshot. Nothing in it outlives the call. */
export interface ExtractContext {
  repoKey: string;
  config: BifrostRepoConfig | null;
  files: ReadonlyMap<string, string>;
  program: AnalysisProgram;
  checker: ts.TypeChecker;
  resolver: ModuleResolver;
  sink: DiagnosticSink;
  /** Product code only: no tests, test support, migrations or declaration files. */
  production: SourceUnit[];
  index: SyntaxIndex;
  values: ValueResolver;
  references: References;
  componentOf: (file: string) => string | undefined;
  isTest: (file: string) => boolean;
  isMigration: (file: string) => boolean;
}

/**
 * Run one unit of extraction. The compiler recurses over untrusted code: one route or call can
 * exhaust the stack, and types that grow without end also break assumptions inside the compiler
 * (a TypeError instead of a diagnostic). Then only that item becomes unknown; callers have to
 * report it, so that giving up is never silent.
 */
export function guarded<T>(run: () => T, onFailure: () => T): T {
  try {
    return run();
  } catch {
    return onFailure();
  }
}

/**
 * `guarded` for a whole step of the extraction, such as all database models. The diagnostic is an
 * error: without the result of the step, nothing may be concluded from what is missing in it.
 */
export function guardedStep<T>(sink: DiagnosticSink, what: string, run: () => T, empty: T): T {
  return guarded(run, () => {
    sink.add('error', 'parse_error', `The ${what} of this repository could not be analysed.`);
    return empty;
  });
}

/** `guarded` for work on one call, reporting a call that had to be given up. */
export function guardedCall(ctx: ExtractContext, call: ts.CallExpression, run: () => void): void {
  guarded(run, () =>
    ctx.sink.add(
      'warning',
      'parse_error',
      'A call is too complex and was not analysed.',
      ctx.program.locate(call),
    ),
  );
}
