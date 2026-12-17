import ts from 'typescript6';

/**
 * Module resolution over an in-memory snapshot: relative paths, tsconfig `baseUrl`/`paths`
 * (including `extends` and project references), package `imports`, and workspace packages.
 * Anything else is an external package. The compiler's own resolver is not used because it probes
 * a file system; this one only consults the snapshot and can be reused outside the compiler.
 */

const CODE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.cts', '.d.ts', '.js', '.jsx', '.mjs', '.cjs'];
/** `import './x.js'` in TypeScript ESM means the file x.ts. */
const SOURCE_FOR: ReadonlyArray<[RegExp, string[]]> = [
  [/\.js$/, ['.ts', '.tsx', '.d.ts']],
  [/\.jsx$/, ['.tsx']],
  [/\.mjs$/, ['.mts']],
  [/\.cjs$/, ['.cts']],
];
const ASSET =
  /\.(?:css|scss|sass|less|svg|png|jpe?g|gif|webp|avif|ico|woff2?|ttf|mp[34]|webm|pdf|txt|md|mdx|html|wasm|graphql|gql|ya?ml)(?:\?.*)?$/i;

export interface Resolution {
  /** Repository-relative file, when the import points into the snapshot. */
  file?: string;
  /** True when the specifier can only mean a file of this repository (relative path or alias). */
  internal: boolean;
}

interface PathMapping {
  dir: string;
  baseUrl?: string;
  paths: Array<{ prefix: string; suffix: string; exact: boolean; targets: string[] }>;
}

interface WorkspacePackage {
  name: string;
  dir: string;
  json: Record<string, unknown>;
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** Join POSIX segments; `undefined` when the result would leave the repository. */
export function joinPath(dir: string, relative: string): string | undefined {
  const out = dir === '' ? [] : dir.split('/');
  for (const segment of relative.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment !== '..') out.push(segment);
    else if (out.length === 0) return undefined;
    else out.pop();
  }
  return out.join('/');
}

export const dirOf = (file: string): string => file.slice(0, Math.max(0, file.lastIndexOf('/')));

export class ModuleResolver {
  private readonly cache = new Map<string, Resolution>();
  private readonly mappings = new Map<string, PathMapping | undefined>();
  private readonly packages: WorkspacePackage[];

  constructor(private readonly files: ReadonlyMap<string, string>) {
    this.packages = [];
    for (const [file, text] of files) {
      if (file !== 'package.json' && !file.endsWith('/package.json')) continue;
      const json = parseJson(text);
      const name = json && typeof json.name === 'string' ? json.name : '';
      if (json) this.packages.push({ name, dir: dirOf(file), json });
    }
  }

  resolve(specifier: string, fromFile: string): Resolution {
    const dir = dirOf(fromFile);
    const key = `${dir}\u0000${specifier}`;
    const cached = this.cache.get(key);
    if (cached) return cached;
    const result = this.compute(specifier, dir);
    this.cache.set(key, result);
    return result;
  }

  static isAsset = (specifier: string): boolean => ASSET.test(specifier);

  private compute(specifier: string, dir: string): Resolution {
    if (/^\.{1,2}(?:\/|$)/.test(specifier)) {
      const target = joinPath(dir, specifier);
      const file = target === undefined ? undefined : this.probe(target);
      return { ...(file ? { file } : {}), internal: true };
    }
    const mapped = this.viaTsconfig(specifier, dir);
    if (mapped) return mapped;
    if (specifier.startsWith('#')) return this.viaPackageImports(specifier, dir);
    const workspace = this.viaWorkspace(specifier);
    if (workspace) return workspace;
    // `@/x` and `~/x` are near-universal aliases for the source root in bundler configs, which are
    // code and therefore not evaluated. They are only accepted when the exact file exists.
    if (/^[@~]\//.test(specifier)) {
      const pkg = this.packageFor(dir);
      for (const root of [joinPath(pkg?.dir ?? '', 'src'), pkg?.dir ?? '']) {
        const file = this.probe(joinPath(root ?? '', specifier.slice(2)) ?? '');
        if (file) return { file, internal: true };
      }
      return { internal: true };
    }
    return { internal: false };
  }

  /** Find the file a path without (or with a different) extension refers to. */
  private probe(target: string): string | undefined {
    for (const [pattern, extensions] of SOURCE_FOR) {
      if (!pattern.test(target)) continue;
      for (const ext of extensions) {
        const candidate = target.replace(pattern, ext);
        if (this.files.has(candidate)) return candidate;
      }
    }
    if (target !== '' && this.files.has(target)) return target;
    for (const ext of [...CODE_EXTENSIONS, '.json']) {
      if (target !== '' && this.files.has(target + ext)) return target + ext;
    }
    const index = target === '' ? 'index' : `${target}/index`;
    return CODE_EXTENSIONS.map((ext) => index + ext).find((f) => this.files.has(f));
  }

  private viaTsconfig(specifier: string, dir: string): Resolution | undefined {
    const mapping = this.mappingFor(dir);
    if (!mapping) return undefined;
    for (const entry of mapping.paths) {
      let rest: string | undefined;
      if (entry.exact) rest = specifier === entry.prefix ? '' : undefined;
      else if (
        specifier.length >= entry.prefix.length + entry.suffix.length &&
        specifier.startsWith(entry.prefix) &&
        specifier.endsWith(entry.suffix)
      ) {
        rest = specifier.slice(entry.prefix.length, specifier.length - entry.suffix.length);
      }
      if (rest === undefined) continue;
      for (const target of entry.targets) {
        const path = joinPath(
          mapping.baseUrl ?? mapping.dir,
          target.replace('*', () => rest!),
        );
        const file = path === undefined ? undefined : this.probe(path);
        if (file) return { file, internal: true };
      }
      // `"*": [...]` matches every package name, so a miss only proves something for real aliases.
      if (entry.prefix !== '') return { internal: !specifier.startsWith('@types/') };
    }
    if (mapping.baseUrl !== undefined) {
      const file = this.probe(joinPath(mapping.baseUrl, specifier) ?? '');
      if (file && CODE_EXTENSIONS.some((e) => file.endsWith(e))) return { file, internal: true };
    }
    return undefined;
  }

  /** Nearest tsconfig/jsconfig at or above `dir` that defines a path mapping. */
  private mappingFor(dir: string): PathMapping | undefined {
    if (this.mappings.has(dir)) return this.mappings.get(dir);
    let found: PathMapping | undefined;
    for (const name of ['tsconfig.json', 'jsconfig.json']) {
      const file = dir === '' ? name : `${dir}/${name}`;
      if (!found && this.files.has(file)) found = this.readMapping(file, new Set());
    }
    const result = found ?? (dir === '' ? undefined : this.mappingFor(dirOf(dir)));
    this.mappings.set(dir, result);
    return result;
  }

  private readMapping(file: string, seen: Set<string>): PathMapping | undefined {
    if (seen.has(file) || seen.size > 20) return undefined;
    seen.add(file);
    const text = this.files.get(file);
    if (text === undefined) return undefined;
    const json: unknown = ts.parseConfigFileTextToJson(file, text).config;
    if (!isRecord(json)) return undefined;
    const dir = dirOf(file);
    const options = isRecord(json.compilerOptions) ? json.compilerOptions : {};
    const baseUrl =
      typeof options.baseUrl === 'string' ? joinPath(dir, options.baseUrl) : undefined;
    if (isRecord(options.paths) || baseUrl !== undefined) {
      return {
        dir,
        ...(baseUrl !== undefined ? { baseUrl } : {}),
        paths: readPaths(options.paths),
      };
    }
    const parents = [json.extends].flat().filter((v): v is string => typeof v === 'string');
    const references = Array.isArray(json.references)
      ? json.references.map((r) => (isRecord(r) && typeof r.path === 'string' ? r.path : ''))
      : [];
    for (const parent of [...parents.reverse(), ...references]) {
      if (!parent.startsWith('.')) continue;
      const base = joinPath(dir, parent);
      if (base === undefined) continue;
      const candidate = [base, `${base}.json`, `${base}/tsconfig.json`].find((f) =>
        this.files.has(f),
      );
      const mapping = candidate ? this.readMapping(candidate, seen) : undefined;
      if (mapping) return mapping;
    }
    return undefined;
  }

  private viaWorkspace(specifier: string): Resolution | undefined {
    const pkg = this.packages
      .filter((p) => p.name !== '' && (specifier === p.name || specifier.startsWith(`${p.name}/`)))
      .sort((a, b) => b.name.length - a.name.length)[0];
    if (!pkg) return undefined;
    const subpath = specifier === pkg.name ? '.' : `.${specifier.slice(pkg.name.length)}`;
    const targets = exportTargets(pkg.json.exports, subpath);
    if (subpath === '.') {
      for (const field of ['source', 'types', 'module', 'main']) {
        const value = pkg.json[field];
        if (typeof value === 'string') targets.push(value);
      }
      targets.push('./src/index', './index');
    } else {
      targets.push(subpath, `./src${subpath.slice(1)}`);
    }
    for (const target of targets) {
      // Build output is never in a snapshot, so also look for the source it was built from.
      for (const path of [target, target.replace(/^(\.\/)?(?:dist|build|lib|out)\//, './src/')]) {
        const joined = joinPath(pkg.dir, path);
        const file =
          joined === undefined ? undefined : this.probe(joined.replace(/\.d\.([cm]?ts)$/, '.$1'));
        if (file) return { file, internal: true };
      }
    }
    return { internal: true };
  }

  private viaPackageImports(specifier: string, dir: string): Resolution {
    const pkg = this.packageFor(dir);
    for (const target of pkg ? exportTargets(pkg.json.imports, specifier) : []) {
      if (!target.startsWith('.')) return { internal: false };
      const file = this.probe(joinPath(pkg!.dir, target) ?? '');
      if (file) return { file, internal: true };
    }
    return { internal: true };
  }

  private packageFor(dir: string): WorkspacePackage | undefined {
    for (let current = dir; ; current = dirOf(current)) {
      const pkg = this.packages.find((p) => p.dir === current);
      if (pkg || current === '') return pkg;
    }
  }
}

function parseJson(text: string): Record<string, unknown> | undefined {
  try {
    const value: unknown = JSON.parse(text);
    return isRecord(value) ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Longest prefix first, the order TypeScript itself uses. */
function readPaths(paths: unknown): PathMapping['paths'] {
  if (!isRecord(paths)) return [];
  return Object.keys(paths)
    .map((pattern) => {
      const star = pattern.indexOf('*');
      const value = paths[pattern];
      return {
        prefix: star < 0 ? pattern : pattern.slice(0, star),
        suffix: star < 0 ? '' : pattern.slice(star + 1),
        exact: star < 0,
        targets: Array.isArray(value)
          ? value.filter((t): t is string => typeof t === 'string')
          : [],
      };
    })
    .sort((a, b) => Number(b.exact) - Number(a.exact) || b.prefix.length - a.prefix.length);
}

/** Candidate files for a subpath of a package.json `exports` or `imports` map. */
function exportTargets(map: unknown, subpath: string): string[] {
  if (typeof map === 'string') return subpath === '.' ? [map] : [];
  if (!isRecord(map)) return [];
  const keys = Object.keys(map);
  const hasSubpaths = keys.some((k) => k.startsWith('.') || k.startsWith('#'));
  if (!hasSubpaths) return subpath === '.' ? conditionTargets(map, 0) : [];
  for (const key of keys) {
    const star = key.indexOf('*');
    if (star < 0) {
      if (key === subpath) return conditionTargets(map[key], 0);
      continue;
    }
    const prefix = key.slice(0, star);
    const suffix = key.slice(star + 1);
    if (subpath.length > key.length - 1 && subpath.startsWith(prefix) && subpath.endsWith(suffix)) {
      const rest = subpath.slice(prefix.length, subpath.length - suffix.length);
      return conditionTargets(map[key], 0).map((t) => t.replace('*', () => rest));
    }
  }
  return [];
}

function conditionTargets(value: unknown, depth: number): string[] {
  if (typeof value === 'string') return [value];
  if (Array.isArray(value)) return value.flatMap((v) => conditionTargets(v, depth + 1));
  if (!isRecord(value) || depth > 5) return [];
  return Object.keys(value).flatMap((k) => conditionTargets(value[k], depth + 1));
}
