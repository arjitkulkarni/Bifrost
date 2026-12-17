import type { EndpointInfo, ModuleInfo } from '../../types';

/**
 * Files that run only on the server of a repository that contains both sides.
 *
 * Both sides share types there, so a read of `account.taxId` in a server module looks like a read
 * of the response. Files that belong to a server by their imports are left out, unless the code
 * around a request can reach them as well.
 */
export function serverOnlyFiles(
  modules: readonly ModuleInfo[],
  endpoints: readonly EndpointInfo[],
  callers: ReadonlySet<string>,
): Set<string> {
  const imports = new Map<string, string[]>();
  const importers = new Map<string, string[]>();
  for (const module of modules) {
    if (module.isTest) continue;
    const targets = module.imports.flatMap((i) => (i.resolvedFile ? [i.resolvedFile] : []));
    imports.set(module.file, targets);
    for (const target of targets) {
      const list = importers.get(target);
      if (list) list.push(module.file);
      else importers.set(target, [module.file]);
    }
  }
  const server = reach(
    endpoints.flatMap((e) => [e.handlerFile, ...e.responseDependsOn]),
    imports,
  );
  // Whoever imports the caller can hand the response on to everything it imports itself.
  const client = reach(reach(callers, importers), imports);
  return new Set([...server].filter((file) => !client.has(file)));
}

function reach(from: Iterable<string>, edges: ReadonlyMap<string, readonly string[]>): Set<string> {
  const seen = new Set(from);
  for (const file of seen) for (const next of edges.get(file) ?? []) seen.add(next);
  return seen;
}
