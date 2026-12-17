import type ts from 'typescript6';
import type { MigrationOperation, MigrationOperationKind } from '../../../types';
import { snippet } from '../../core/ast';
import type { AnalysisProgram } from '../../core/program';

/** Collects the operations of one migration with the line in that migration they belong to. */

/** Operations that remove or reinterpret stored data whatever their arguments are. */
const ALWAYS_DESTRUCTIVE = new Set<MigrationOperationKind>([
  'renameField',
  'dropField',
  'changeType',
  'dropCollection',
  'renameCollection',
  'sqlDropTable',
  'sqlDropColumn',
  'sqlRenameColumn',
  'sqlAlterColumnType',
]);

export interface OperationTarget {
  collection?: string | undefined;
  field?: string | undefined;
  to?: string | undefined;
  /** Only needed for kinds that can go either way, such as `updateData`. */
  destructive?: boolean;
}

export function operation(
  kind: MigrationOperationKind,
  line: number,
  target: OperationTarget = {},
  detail?: string,
): MigrationOperation {
  const { collection, field, to, destructive } = target;
  return {
    kind,
    ...(collection === undefined ? {} : { collection }),
    ...(field === undefined ? {} : { field }),
    ...(to === undefined ? {} : { to }),
    destructive: destructive ?? ALWAYS_DESTRUCTIVE.has(kind),
    line,
    ...(detail === undefined ? {} : { detail }),
  };
}

const MAX_OPERATIONS = 500;

export class OperationRecorder {
  readonly operations: MigrationOperation[] = [];
  private readonly seen = new Set<string>();
  /** Calls in the migration file that led into helpers of other files, outermost first. */
  private readonly callSites: ts.Node[] = [];

  constructor(
    private readonly program: AnalysisProgram,
    private readonly file: string,
  ) {}

  add(kind: MigrationOperationKind, node: ts.Node, target?: OperationTarget): void {
    this.push(
      operation(kind, this.lineOf(node), target, kind === 'unknown' ? snippet(node) : undefined),
    );
  }

  push(op: MigrationOperation): void {
    // One unreadable statement often contains several unreadable calls; one entry says enough.
    const key = op.kind === 'unknown' ? `unknown:${op.line}` : JSON.stringify(op);
    if (this.seen.has(key) || this.operations.length >= MAX_OPERATIONS) return;
    this.seen.add(key);
    const isLast = this.operations.length === MAX_OPERATIONS - 1;
    this.operations.push(
      isLast ? operation('unknown', op.line, {}, 'further operations were not listed') : op,
    );
  }

  /** Run `visit` for a helper called at `site`, so its operations can be reported at that line. */
  inside(site: ts.Node, visit: () => void): void {
    this.callSites.push(site);
    visit();
    this.callSites.pop();
  }

  lineOf(node: ts.Node): number {
    const candidates = [node, ...[...this.callSites].reverse()];
    const local = candidates.find((n) => this.program.fileOf(n) === this.file);
    return local ? this.program.locate(local).line : 1;
  }
}
