/**
 * @bifrost/engine/risk is what the web app loads. These tests follow the entry of package.json the
 * way a bundler does, and run the result in a context that has neither Node.js nor packages.
 */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createContext, runInContext } from 'node:vm';
import { scoreRisk as fromPackage } from '@bifrost/engine/risk';
import ts from 'typescript6';
import { describe, expect, it } from 'vitest';
import { scoreRisk } from '../../src/risk/score';
import { randomInput, seeded } from './helpers';

const PACKAGE = fileURLToPath(new URL('../../', import.meta.url));
const { exports: entries } = JSON.parse(readFileSync(resolve(PACKAGE, 'package.json'), 'utf8')) as {
  exports: Record<string, string>;
};
const ENTRY = resolve(PACKAGE, entries['./risk']!);

/**
 * JavaScript of a file. An import stays unless it is marked as a type, also when nothing uses it:
 * that is the strictest reading, and no bundler keeps more.
 */
const compile = (file: string, module: ts.ModuleKind): string =>
  ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: {
      module,
      target: ts.ScriptTarget.ES2022,
      verbatimModuleSyntax: module === ts.ModuleKind.ESNext,
    },
  }).outputText;

const importsOf = (file: string): string[] =>
  ts
    .preProcessFile(compile(file, ts.ModuleKind.ESNext), true, true)
    .importedFiles.map(({ fileName }) => fileName);

const fileOf = (importer: string, name: string): string => {
  const path = resolve(dirname(importer), name);
  return existsSync(`${path}.ts`) ? `${path}.ts` : resolve(path, 'index.ts');
};

/** Every file that the entry loads, with the imports that are still there at run time. */
function loadedFiles(entry: string): Map<string, string[]> {
  const loaded = new Map<string, string[]>();
  const open = [entry];
  for (let file = open.pop(); file !== undefined; file = open.pop()) {
    if (loaded.has(file)) continue;
    const imports = importsOf(file);
    loaded.set(file, imports);
    for (const name of imports) {
      if (name.startsWith('.')) open.push(fileOf(file, name));
    }
  }
  return loaded;
}

/** Runs the entry with nothing but the language itself: no process, no require, no timers. */
function loadAlone(entry: string): Record<string, unknown> {
  const context = createContext(Object.create(null) as object, {
    codeGeneration: { strings: false, wasm: false },
  });
  const modules = new Map<string, Record<string, unknown>>();
  const load = (file: string): Record<string, unknown> => {
    const known = modules.get(file);
    if (known) return known;
    const exported: Record<string, unknown> = {};
    modules.set(file, exported);
    const code = compile(file, ts.ModuleKind.CommonJS);
    const run = runInContext(`(function (exports, require) {${code}\n})`, context, {
      filename: file,
    }) as (exports: object, require: (name: string) => unknown) => void;
    run(exported, (name) => {
      if (!name.startsWith('.')) throw new Error(`${file} needs ${name}`);
      return load(fileOf(file, name));
    });
    return exported;
  };
  return load(entry);
}

describe('@bifrost/engine/risk', () => {
  it('needs no package and no module of Node.js, so neither zod nor the analysis comes along', () => {
    const files = loadedFiles(ENTRY);
    expect(files.size).toBeGreaterThan(1);
    const foreign = [...files].flatMap(([file, imports]) =>
      imports.filter((name) => !name.startsWith('.')).map((name) => `${file}: ${name}`),
    );
    expect(foreign).toEqual([]);
    const folder = dirname(ENTRY);
    expect([...files.keys()].filter((file) => dirname(file) !== folder)).toEqual([]);
  });

  it('would be caught here if it did', () => {
    // The main entry needs both, which shows that this test can see them.
    const imports = [...loadedFiles(resolve(PACKAGE, entries['.']!)).values()].flat();
    expect(imports).toEqual(expect.arrayContaining(['@bifrost/shared', 'typescript6']));
    expect(imports.some((name) => name === 'node:crypto' || name === 'crypto')).toBe(true);
    expect(() => loadAlone(resolve(PACKAGE, 'src/risk/assess.ts'))).toThrow(/needs /);
  });

  it('gives the same result where nothing else exists', () => {
    const alone = loadAlone(ENTRY).scoreRisk as typeof scoreRisk;
    const random = seeded(7);
    for (let i = 0; i < 200; i += 1) {
      const input = randomInput(random);
      const expected = scoreRisk(input);
      expect(JSON.parse(JSON.stringify(alone(input)))).toEqual(
        JSON.parse(JSON.stringify(expected)),
      );
      expect(fromPackage(input)).toEqual(expected);
    }
  });
});
