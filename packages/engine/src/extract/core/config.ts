import picomatch from 'picomatch';
import { parseRepoConfig, type BifrostRepoConfig } from '@bifrost/shared';
import type { DiagnosticSink } from './diagnostics';

/**
 * Repository configuration. A missing or invalid file never gets replaced by an invented one:
 * the model carries `config: null`, modules have no component, and a diagnostic says why.
 */

export const CONFIG_FILE = 'bifrost.config.json';

/** The schema's default test patterns, kept in sync by a test. */
export const DEFAULT_TEST_PATTERNS = [
  '**/*.test.ts',
  '**/*.test.tsx',
  '**/*.spec.ts',
  '**/*.spec.tsx',
  '**/__tests__/**/*.ts',
];

/** Conventional test names for JavaScript; only used when the repository did not choose patterns. */
const EXTRA_TEST_PATTERNS = [
  '**/*.{test,spec}.{js,jsx,mjs,cjs,mts,cts}',
  '**/__tests__/**/*.{tsx,js,jsx,mjs,cjs}',
];

export function loadConfig(
  files: ReadonlyMap<string, string>,
  repoKey: string,
  sink: DiagnosticSink,
): BifrostRepoConfig | null {
  const raw = files.get(CONFIG_FILE);
  if (raw === undefined) {
    sink.add(
      'warning',
      'config_missing',
      `${CONFIG_FILE} was not found, so files are not assigned to components and no checks are declared.`,
    );
    return null;
  }
  const location = { repoKey, file: CONFIG_FILE, line: 1 };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    sink.add(
      'error',
      'config_invalid',
      `${CONFIG_FILE} is not valid JSON and was ignored.`,
      location,
    );
    return null;
  }
  const result = parseRepoConfig(parsed);
  if (!result.ok) {
    const issues = result.issues.slice(0, 5).join('; ');
    sink.add('error', 'config_invalid', `${CONFIG_FILE} was ignored: ${issues}`, location);
    return null;
  }
  return acceptConfig(result.config, sink, location);
}

/** Rejects configs whose glob patterns could take exponential time to match. */
export function acceptConfig(
  config: BifrostRepoConfig,
  sink: DiagnosticSink,
  location?: { repoKey: string; file: string; line: number },
): BifrostRepoConfig | null {
  const patterns = [...config.components.flatMap((c) => c.paths), ...config.tests.patterns];
  const unsafe = patterns.find((p) => !isSafeGlob(p));
  if (unsafe === undefined) return config;
  sink.add(
    'error',
    'config_invalid',
    `${CONFIG_FILE} was ignored: the path pattern "${unsafe.slice(0, 80)}" is too complex to match safely.`,
    location,
  );
  return null;
}

/**
 * Globs come from the analysed repository and are compiled to regular expressions. Many globstars
 * or repeated groups make those backtrack catastrophically, so only ordinary patterns are accepted.
 */
export function isSafeGlob(pattern: string): boolean {
  if (pattern.length > 256) return false;
  if (/[+*?@!]\([^)]*[+*(]/.test(pattern)) return false;
  return (
    (pattern.match(/\*/g)?.length ?? 0) <= 12 && (pattern.match(/[+*?@!]\(/g)?.length ?? 0) <= 4
  );
}

/** Component lookup with each pattern compiled once; same rule as `componentKeyForFile`. */
export function componentMatcher(
  config: BifrostRepoConfig | null,
): (file: string) => string | undefined {
  if (!config) return () => undefined;
  const compiled = config.components.map((c) => ({
    id: c.id,
    match: picomatch(c.paths, { dot: true }),
  }));
  const cache = new Map<string, string | undefined>();
  return (file) => {
    if (cache.has(file)) return cache.get(file);
    const id = compiled.find((c) => c.match(file))?.id;
    cache.set(file, id);
    return id;
  };
}

/** Files the test command would run. */
export function testMatcher(config: BifrostRepoConfig | null): (file: string) => boolean {
  const configured = config?.tests.patterns ?? DEFAULT_TEST_PATTERNS;
  const isDefault =
    configured.length === DEFAULT_TEST_PATTERNS.length &&
    configured.every((p, i) => p === DEFAULT_TEST_PATTERNS[i]);
  const patterns = isDefault ? [...configured, ...EXTRA_TEST_PATTERNS] : configured;
  if (patterns.length === 0) return () => false;
  const match = picomatch(patterns, { dot: true });
  return (file) => match(file);
}

const TEST_NAME = /\.(?:test|spec|stories|story|mock|cy|e2e)\.[cm]?[jt]sx?$/;
const TEST_DIRS = new Set(['__tests__', '__mocks__', '__fixtures__']);
/** Only conventional outside the source tree: `src/routes/tests/` may well be a product feature. */
const OUTER_TEST_DIRS = new Set([
  'test',
  'tests',
  'e2e',
  'cypress',
  'playwright',
  'fixtures',
  'mocks',
]);
const SOURCE_DIRS = new Set(['src', 'app', 'lib', 'server']);

/**
 * Support code that is neither product code nor a runnable test: calls and routes found here must
 * not be mistaken for real consumers and endpoints.
 */
export function isTestSupportFile(file: string): boolean {
  if (TEST_NAME.test(file)) return true;
  let insideSource = false;
  for (const segment of file.split('/').slice(0, -1)) {
    if (TEST_DIRS.has(segment)) return true;
    if (!insideSource && OUTER_TEST_DIRS.has(segment)) return true;
    if (SOURCE_DIRS.has(segment)) insideSource = true;
  }
  return false;
}
