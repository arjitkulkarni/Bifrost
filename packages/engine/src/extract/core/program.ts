import ts from 'typescript6';
import type { SourceLocation } from '@bifrost/shared';
import { nestingDepth } from './ast';
import type { DiagnosticSink } from './diagnostics';
import { looksGenerated, ROOT, scriptKindOf } from './files';
import { MINIMAL_LIB } from './lib';
import type { ModuleResolver } from './modules';

/**
 * Builds one in-memory TypeScript program over a snapshot. Nothing is read from disk: files come
 * from the snapshot, globals from the embedded library, and unknown packages stay unresolved so
 * that their values have type `any`.
 */

const LIB_FILE = '/__engine__/lib.d.ts';
/** Beyond this the compiler's recursive passes risk a stack overflow; real code stays under ~200. */
const MAX_NESTING = 700;
const MAX_FILE_CHARS = 1_500_000;

const OPTIONS: ts.CompilerOptions = {
  target: ts.ScriptTarget.ESNext,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: ts.ModuleDetectionKind.Auto,
  jsx: ts.JsxEmit.Preserve,
  strict: true,
  allowJs: true,
  checkJs: false,
  noLib: true,
  noEmit: true,
  skipLibCheck: true,
  resolveJsonModule: true,
  allowImportingTsExtensions: true,
  esModuleInterop: true,
  types: [],
};

export interface SourceUnit {
  /** Repository-relative path. */
  file: string;
  source: ts.SourceFile;
}

export interface AnalysisProgram {
  checker: ts.TypeChecker;
  /** Analysed code files in path order. */
  units: SourceUnit[];
  sourceFor(file: string): ts.SourceFile | undefined;
  /** The symbol that holds a file's exports, for ES and CommonJS modules alike. */
  moduleOf(source: ts.SourceFile): ts.Symbol | undefined;
  /** Repository-relative path of the file containing `node`; undefined for the embedded library. */
  fileOf(node: ts.Node): string | undefined;
  locate(node: ts.Node): SourceLocation;
  isLibNode(node: ts.Node): boolean;
}

export interface ProgramInput {
  repoKey: string;
  files: ReadonlyMap<string, string>;
  resolver: ModuleResolver;
  sink: DiagnosticSink;
  maxSourceFiles: number;
  /** Files that should be kept first when the limit is reached (product code before tests). */
  isLowPriority: (file: string) => boolean;
}

export function createAnalysisProgram(input: ProgramInput): AnalysisProgram {
  const { files, repoKey, resolver, sink } = input;
  const parsed = new Map<string, ts.SourceFile>();
  for (const file of selectFiles(input)) {
    const source = parseGuarded(file, files.get(file)!, repoKey, sink);
    if (source) parsed.set(ROOT + file, source);
  }
  const lib = ts.createSourceFile(LIB_FILE, MINIMAL_LIB, ts.ScriptTarget.ESNext, true);

  const getSourceFile = (name: string): ts.SourceFile | undefined => {
    if (name === LIB_FILE) return lib;
    const existing = parsed.get(name);
    if (existing) return existing;
    // JSON modules are only materialised when something imports them.
    const path = name.startsWith(ROOT) ? name.slice(ROOT.length) : '';
    const text = path.endsWith('.json') ? files.get(path) : undefined;
    if (text === undefined || text.length > MAX_FILE_CHARS) return undefined;
    const source = ts.createSourceFile(name, text, ts.ScriptTarget.JSON, true, ts.ScriptKind.JSON);
    if (nestingDepth(source, MAX_NESTING) > MAX_NESTING) return undefined;
    parsed.set(name, source);
    return source;
  };

  const host: ts.CompilerHost = {
    getSourceFile,
    getDefaultLibFileName: () => LIB_FILE,
    writeFile: () => undefined,
    getCurrentDirectory: () => '/',
    getCanonicalFileName: (f) => f,
    useCaseSensitiveFileNames: () => true,
    getNewLine: () => '\n',
    fileExists: (f) => f === LIB_FILE || parsed.has(f) || files.has(f.slice(ROOT.length)),
    readFile: (f) => (f.startsWith(ROOT) ? files.get(f.slice(ROOT.length)) : undefined),
    resolveModuleNameLiterals: (literals, containingFile) =>
      literals.map((literal) => {
        const from = containingFile.startsWith(ROOT) ? containingFile.slice(ROOT.length) : '';
        const { file } = resolver.resolve(literal.text, from);
        const fileName = file === undefined ? undefined : ROOT + file;
        const usable =
          fileName !== undefined && (parsed.has(fileName) || fileName.endsWith('.json'));
        return {
          resolvedModule: usable
            ? {
                resolvedFileName: fileName,
                extension: extensionOf(fileName),
                isExternalLibraryImport: false,
              }
            : undefined,
        };
      }),
    resolveTypeReferenceDirectiveReferences: (directives: readonly unknown[]) =>
      directives.map(() => ({ resolvedTypeReferenceDirective: undefined })),
  };

  const rootNames = [LIB_FILE, ...parsed.keys()];
  const program = ts.createProgram({ rootNames, options: OPTIONS, host });
  const checker = program.getTypeChecker();

  const fileOf = (node: ts.Node): string | undefined => {
    const name = node.getSourceFile()?.fileName;
    return name?.startsWith(ROOT) ? name.slice(ROOT.length) : undefined;
  };
  const units = [...parsed.keys()]
    .filter((name) => !name.endsWith('.json'))
    .map((name) => ({ file: name.slice(ROOT.length), source: program.getSourceFile(name)! }))
    .filter((unit) => unit.source !== undefined);

  return {
    checker,
    units,
    sourceFor: (file) => program.getSourceFile(ROOT + file),
    moduleOf: (source) =>
      // The public API answers for ES modules only; CommonJS files carry the symbol from binding.
      checker.getSymbolAtLocation(source) ?? (source as { symbol?: ts.Symbol }).symbol,
    fileOf,
    locate: (node) => {
      const source = node.getSourceFile();
      const { line, character } = source.getLineAndCharacterOfPosition(node.getStart(source));
      return { repoKey, file: fileOf(node) ?? '', line: line + 1, column: character + 1 };
    },
    isLibNode: (node) => node.getSourceFile()?.fileName === LIB_FILE,
  };
}

/** Code files worth type-checking, within the configured limit. */
function selectFiles(input: ProgramInput): string[] {
  const { files, repoKey, sink, maxSourceFiles } = input;
  const candidates: string[] = [];
  for (const [file, text] of files) {
    if (scriptKindOf(file) === undefined) continue;
    if (text.length > MAX_FILE_CHARS || looksGenerated(file, text)) {
      sink.add(
        'info',
        'file_limit',
        `${file} looks generated or is very large and was not analysed.`,
        {
          repoKey,
          file,
          line: 1,
        },
      );
      continue;
    }
    candidates.push(file);
  }
  if (candidates.length <= maxSourceFiles) return candidates;
  const ranked = [
    ...candidates.filter((f) => !input.isLowPriority(f)),
    ...candidates.filter((f) => input.isLowPriority(f)),
  ];
  sink.add(
    'warning',
    'file_limit',
    `${candidates.length - maxSourceFiles} of ${candidates.length} source files were not analysed because the limit of ${maxSourceFiles} was reached.`,
  );
  return ranked.slice(0, Math.max(0, maxSourceFiles)).sort((a, b) => (a < b ? -1 : 1));
}

/**
 * Parses one untrusted file. Syntax errors are reported but the recovered tree is still used; a
 * file nested deeply enough to overflow the compiler's recursion is left out entirely.
 */
function parseGuarded(
  file: string,
  text: string,
  repoKey: string,
  sink: DiagnosticSink,
): ts.SourceFile | undefined {
  const tooDeep = () => {
    sink.add('error', 'parse_error', `${file} is nested too deeply and was not analysed.`, {
      repoKey,
      file,
      line: 1,
    });
    return undefined;
  };
  let source: ts.SourceFile;
  try {
    source = ts.createSourceFile(
      ROOT + file,
      text,
      ts.ScriptTarget.ESNext,
      true,
      scriptKindOf(file),
    );
    if (nestingDepth(source, MAX_NESTING) > MAX_NESTING) return tooDeep();
  } catch {
    // The parser is recursive; a RangeError here means hostile nesting, not an engine fault.
    return tooDeep();
  }
  const errors = (source as unknown as { parseDiagnostics?: readonly ts.DiagnosticWithLocation[] })
    .parseDiagnostics;
  const first = errors?.[0];
  if (first) {
    const { line, character } = source.getLineAndCharacterOfPosition(
      Math.min(first.start, text.length),
    );
    const message = ts.flattenDiagnosticMessageText(first.messageText, ' ');
    sink.add('warning', 'parse_error', `${file} has a syntax error: ${message}`, {
      repoKey,
      file,
      line: line + 1,
      column: character + 1,
    });
  }
  return source;
}

function extensionOf(file: string): ts.Extension {
  const match = /(\.d\.[cm]?ts|\.[cm]?[jt]sx?|\.json)$/.exec(file)?.[1];
  return (match ?? '.ts') as ts.Extension;
}
