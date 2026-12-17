import type { BifrostRepoConfig } from '@bifrost/shared';
import type { RepoModel, RepoSnapshot } from '../types';
import { extractConsumers } from './consumers';
import {
  acceptConfig,
  componentMatcher,
  isTestSupportFile,
  loadConfig,
  testMatcher,
} from './core/config';
import { guardedStep, type ExtractContext } from './core/context';
import { DiagnosticSink } from './core/diagnostics';
import { isDeclarationFile, readSnapshotFiles } from './core/files';
import { ModuleResolver } from './core/modules';
import { createAnalysisProgram } from './core/program';
import { References } from './core/references';
import { SyntaxIndex } from './core/syntaxIndex';
import { TemplateEvaluator } from './core/templates';
import { ValueResolver } from './core/values';
import { extractDatabase } from './data';
import { migrationFileMatcher } from './data/migrations';
import { extractEndpoints } from './endpoints';
import { extractEnvRefs } from './env';
import { extractModules, extractTests } from './moduleInfo';

/**
 * Builds the structural model of one repository at one commit: modules, endpoints with response
 * shapes, HTTP consumers with the fields they read, environment variables, database models and
 * migrations.
 *
 * Pure and deterministic: everything comes from the snapshot, repository code is parsed and
 * type-checked but never executed, and whatever cannot be established is listed in `diagnostics`.
 */

export interface ExtractOptions {
  /** Use this config instead of parsing bifrost.config.json from the snapshot. */
  configOverride?: BifrostRepoConfig | null;
  /** Upper bound on source files analysed with the type checker. */
  maxSourceFiles?: number;
}

const DEFAULT_MAX_SOURCE_FILES = 4000;

export function extractRepoModel(snapshot: RepoSnapshot, options: ExtractOptions = {}): RepoModel {
  const { repoKey } = snapshot;
  const sink = new DiagnosticSink();
  const files = readSnapshotFiles(snapshot);
  if (snapshot.truncated) {
    const { skippedFiles, reason } = snapshot.truncated;
    sink.add(
      'warning',
      'file_limit',
      `${skippedFiles} files of this repository were not loaded: ${reason}.`,
    );
  }
  const config =
    options.configOverride === undefined
      ? loadConfig(files, repoKey, sink)
      : options.configOverride && acceptConfig(options.configOverride, sink);

  const componentOf = componentMatcher(config);
  const isTest = testMatcher(config);
  const isMigration = migrationFileMatcher(config);
  const isSupport = (file: string) => isTest(file) || isTestSupportFile(file);
  const resolver = new ModuleResolver(files);
  const program = createAnalysisProgram({
    repoKey,
    files,
    resolver,
    sink,
    maxSourceFiles: options.maxSourceFiles ?? DEFAULT_MAX_SOURCE_FILES,
    isLowPriority: isSupport,
  });

  const production = program.units.filter(
    (u) => !isSupport(u.file) && !isMigration(u.file) && !isDeclarationFile(u.file),
  );
  const index = new SyntaxIndex(production, resolver);
  const values = new ValueResolver(program, resolver, index);
  const references = new References(program, index, values);
  const ctx: ExtractContext = {
    repoKey,
    config,
    files,
    program,
    checker: program.checker,
    resolver,
    sink,
    production,
    index,
    values,
    references,
    componentOf,
    isTest,
    isMigration,
  };
  const templates = new TemplateEvaluator(ctx);

  const step = <T>(what: string, run: () => T, empty: T) => guardedStep(sink, what, run, empty);
  const modules = step('modules', () => extractModules(ctx), []);
  const endpoints = step('endpoints', () => extractEndpoints(ctx, templates), []);
  const consumers = step(
    'requests',
    () => extractConsumers(ctx, templates, endpoints, modules),
    [],
  );
  const { dbModels, dbAccesses, migrations } = step(
    'database models and migrations',
    () => extractDatabase(ctx, templates),
    { dbModels: [], dbAccesses: [], migrations: [] },
  );
  return {
    repoKey,
    sha: snapshot.sha,
    config,
    modules,
    endpoints,
    consumers,
    envRefs: step('environment variables', () => extractEnvRefs(ctx), []),
    dbModels,
    dbAccesses,
    migrations,
    tests: extractTests(modules),
    diagnostics: sink.list(),
  };
}
