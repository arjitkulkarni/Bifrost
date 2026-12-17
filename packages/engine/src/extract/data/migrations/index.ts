import ts from 'typescript6';
import type { BifrostRepoConfig } from '@bifrost/shared';
import type { MigrationInfo } from '../../../types';
import { isFunctionNode, memberAccess, unwrap, type FunctionNode } from '../../core/ast';
import { isTestSupportFile } from '../../core/config';
import { guarded, type ExtractContext } from '../../core/context';
import { isDeclarationFile } from '../../core/files';
import { compareText } from '../../core/order';
import type { SourceUnit } from '../../core/program';
import type { TemplateEvaluator } from '../../core/templates';
import type { Env } from '../../core/values';
import type { CollectionFinder } from '../accesses';
import { OperationRecorder } from './recorder';
import { isDownFile, readSqlMigration } from './sqlFiles';
import { StepReader } from './stepReader';

/**
 * Finds migration files and reads what their forward step does to stored data. Files that look
 * like migrations but cannot be read are reported, never skipped silently.
 */

const DEFAULT_DIRECTORY = 'migrations';
/** Migration tools order files by a leading timestamp or version; helpers have plain names. */
const VERSIONED_NAME = /^(?:V|v)?\d+[._-]/;

/** Is this file inside the migrations directory, at the root or within a workspace package? */
export function migrationFileMatcher(config: BifrostRepoConfig | null): (file: string) => boolean {
  const directory = (config?.database.migrationsDir ?? DEFAULT_DIRECTORY)
    .replace(/\\/g, '/')
    .replace(/^(?:\.?\/)+/, '')
    .replace(/\/+$/, '');
  if (directory === '' || directory === '.') return () => false;
  return (file) => file.startsWith(`${directory}/`) || file.includes(`/${directory}/`);
}

export function extractMigrations(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  collections: CollectionFinder,
): MigrationInfo[] {
  const out: MigrationInfo[] = [];
  const isCandidate = (file: string) =>
    ctx.isMigration(file) &&
    !ctx.isTest(file) &&
    !isTestSupportFile(file) &&
    !isDeclarationFile(file);
  const add = (migration: Omit<MigrationInfo, 'repoKey'>): void => {
    out.push({ repoKey: ctx.repoKey, ...migration });
    const unreadable = migration.operations.filter((op) => op.kind === 'unknown');
    if (unreadable.length === 0) return;
    ctx.sink.add(
      'warning',
      'unsupported_migration',
      `${migration.file} contains ${unreadable.length === 1 ? 'a step' : `${unreadable.length} steps`} whose effect on stored data could not be determined.`,
      { repoKey: ctx.repoKey, file: migration.file, line: unreadable[0]!.line },
    );
  };

  for (const unit of ctx.program.units) {
    if (!isCandidate(unit.file)) continue;
    const unsupported = (reason: string) =>
      ctx.sink.add('warning', 'unsupported_migration', `${unit.file} ${reason}`, {
        repoKey: ctx.repoKey,
        file: unit.file,
        line: 1,
      });
    const migration = guarded(
      () => readScript(ctx, templates, collections, unit),
      () => null,
    );
    if (migration) add(migration);
    else if (migration === null) unsupported('is nested too deeply to be read as a migration.');
    else if (VERSIONED_NAME.test(unit.file.split('/').pop() ?? '')) {
      unsupported('is named like a migration but exports no readable "up" function.');
    }
  }
  for (const file of ctx.files.keys()) {
    if (!/\.sql$/i.test(file) || !isCandidate(file) || isDownFile(file)) continue;
    add({
      file,
      location: { repoKey: ctx.repoKey, file, line: 1 },
      ...readSqlMigration(file, ctx.files),
    });
  }
  return out.sort((a, b) => compareText(a.file, b.file));
}

interface Step {
  fn: FunctionNode;
  env?: Env;
}

function readScript(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
  collections: CollectionFinder,
  unit: SourceUnit,
): Omit<MigrationInfo, 'repoKey'> | undefined {
  const up = findStep(ctx, unit.source, 'up');
  if (!up) return undefined;
  const down = findStep(ctx, unit.source, 'down');
  const recorder = new OperationRecorder(ctx.program, unit.file);
  new StepReader(ctx, templates, collections, recorder, new Set([up.fn])).read(up.fn, up.env);
  return {
    file: unit.file,
    location: ctx.program.locate(up.fn),
    operations: recorder.operations,
    hasDown: down !== undefined && changesSomething(down.fn),
  };
}

/** `export function up`, `exports.up = …`, `module.exports = { up }`, `export default { up }`, classes. */
function findStep(
  ctx: ExtractContext,
  source: ts.SourceFile,
  name: 'up' | 'down',
): Step | undefined {
  const module = { node: source };
  const { values } = ctx;
  const candidates = [
    ...values.member(module, name),
    ...values.member(module, 'default').flatMap((v) => values.member(v, name)),
    ...source.statements
      .filter(ts.isClassDeclaration)
      .flatMap((node) =>
        node.members.filter((m) => ts.isMethodDeclaration(m) && m.name.getText() === name),
      )
      .map((node) => ({ node })),
  ];
  for (const { node, env } of candidates as Array<{ node: ts.Node; env?: Env }>) {
    if (isFunctionNode(node) && node.body) return { fn: node, ...(env ? { env } : {}) };
  }
  return undefined;
}

/**
 * Many generators create a `down` that only throws or returns. A rollback has to call something
 * other than the console.
 */
function changesSomething(fn: FunctionNode): boolean {
  const stack: ts.Node[] = fn.body ? [fn.body] : [];
  while (stack.length > 0) {
    const node = stack.pop()!;
    if (ts.isThrowStatement(node)) continue;
    if (ts.isTaggedTemplateExpression(node)) return true;
    if (ts.isCallExpression(node)) {
      const target = memberAccess(unwrap(node.expression))?.target;
      const isInert =
        target !== undefined &&
        ts.isIdentifier(target) &&
        /^(?:console|Promise|logger|log)$/.test(target.text);
      if (!isInert) return true;
    }
    ts.forEachChild(node, (child) => {
      stack.push(child);
    });
  }
  return false;
}
