import ts from 'typescript6';
import type { ImportRef, ModuleInfo, TestFileInfo } from '../types';
import { unwrap, walk } from './core/ast';
import type { DiagnosticSink } from './core/diagnostics';
import { ModuleResolver } from './core/modules';
import { compareText, sortedUnique } from './core/order';
import type { AnalysisProgram, SourceUnit } from './core/program';

/** Module graph facts: what each file imports and exports, and which files each test covers. */

export interface ModuleContext {
  repoKey: string;
  program: AnalysisProgram;
  resolver: ModuleResolver;
  sink: DiagnosticSink;
  componentOf: (file: string) => string | undefined;
  isTest: (file: string) => boolean;
}

export function extractModules(ctx: ModuleContext): ModuleInfo[] {
  return ctx.program.units.map((unit) => {
    const componentKey = ctx.componentOf(unit.file);
    return {
      repoKey: ctx.repoKey,
      file: unit.file,
      ...(componentKey ? { componentKey } : {}),
      imports: importsOf(ctx, unit),
      exports: exportsOf(ctx, unit),
      isTest: ctx.isTest(unit.file),
    };
  });
}

function importsOf(ctx: ModuleContext, { file, source }: SourceUnit): ImportRef[] {
  const out = new Map<string, ImportRef>();
  const add = (specifier: ts.Node | undefined): void => {
    if (!specifier || !ts.isStringLiteralLike(specifier)) return;
    const { line } = ctx.program.locate(specifier);
    const key = `${line}\u0000${specifier.text}`;
    if (out.has(key)) return;
    const resolution = ctx.resolver.resolve(specifier.text, file);
    out.set(key, {
      specifier: specifier.text,
      ...(resolution.file !== undefined ? { resolvedFile: resolution.file } : {}),
      line,
    });
    if (
      resolution.file === undefined &&
      resolution.internal &&
      !ModuleResolver.isAsset(specifier.text)
    ) {
      ctx.sink.add(
        'warning',
        'unresolved_import',
        `Import "${specifier.text}" does not match any analysed file.`,
        ctx.program.locate(specifier),
      );
    }
  };
  walk(source, (node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) add(node.moduleSpecifier);
    else if (ts.isExternalModuleReference(node)) add(node.expression);
    else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument))
      add(node.argument.literal);
    else if (ts.isCallExpression(node)) {
      const isImport = node.expression.kind === ts.SyntaxKind.ImportKeyword;
      const isRequire = ts.isIdentifier(node.expression) && node.expression.text === 'require';
      if (isImport || isRequire) add(node.arguments[0]);
    }
  });
  return [...out.values()].sort((a, b) => a.line - b.line || compareText(a.specifier, b.specifier));
}

function exportsOf(ctx: ModuleContext, { source }: SourceUnit): string[] {
  const { checker } = ctx.program;
  const module = ctx.program.moduleOf(source);
  if (!module) return [];
  const names = checker.getExportsOfModule(module).map((s) => s.name);
  const assigned = module.exports?.get(ts.InternalSymbolName.ExportEquals);
  if (assigned) {
    // `module.exports = { a, b }` can be imported as a whole and by name.
    names.push('default');
    const assignment = assigned.declarations?.find(ts.isBinaryExpression);
    if (assignment && ts.isObjectLiteralExpression(unwrap(assignment.right))) {
      names.push(
        ...checker.getPropertiesOfType(checker.getTypeOfSymbol(assigned)).map((s) => s.name),
      );
    }
  }
  return sortedUnique(names.filter((n) => n !== 'export='));
}

/** A test covers the files it imports and the files those import directly. */
export function extractTests(modules: readonly ModuleInfo[]): TestFileInfo[] {
  const byFile = new Map(modules.map((m) => [m.file, m]));
  const targets = (module: ModuleInfo | undefined): string[] =>
    (module?.imports ?? []).flatMap((i) => (i.resolvedFile !== undefined ? [i.resolvedFile] : []));
  return modules
    .filter((m) => m.isTest)
    .map((test) => {
      const direct = targets(test);
      const reached = new Set([...direct, ...direct.flatMap((file) => targets(byFile.get(file)))]);
      reached.delete(test.file);
      return {
        repoKey: test.repoKey,
        file: test.file,
        ...(test.componentKey ? { componentKey: test.componentKey } : {}),
        importedFiles: sortedUnique(reached),
      };
    });
}
