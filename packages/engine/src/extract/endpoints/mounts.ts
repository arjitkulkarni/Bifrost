import type ts from 'typescript6';
import { joinRoutePaths, normalizeRoutePath } from '../../util/paths';
import type { Mount } from './routes';
import type { RouterOrigin } from './routers';

/** Computes the full path prefixes under which a router is reachable. */

const MAX_PREFIXES = 64;

export interface Prefix {
  path: string;
  /** The chain of mounts ends at an application. */
  rooted: boolean;
  /** The chain contains a computed prefix, so `path` is incomplete. */
  computed?: Mount;
}

export class MountResolver {
  private readonly byChild = new Map<ts.Node, Mount[]>();
  private readonly cache = new Map<ts.Node, Prefix[]>();

  constructor(mounts: readonly Mount[]) {
    for (const mount of mounts) {
      const list = this.byChild.get(mount.child.node);
      if (list) list.push(mount);
      else this.byChild.set(mount.child.node, [mount]);
    }
  }

  prefixesOf(origin: RouterOrigin, visiting: ReadonlySet<ts.Node> = new Set()): Prefix[] {
    const cached = this.cache.get(origin.node);
    if (cached) return cached;
    const mounts = this.byChild.get(origin.node);
    if (!mounts) return [{ path: '/', rooted: origin.kind === 'app' }];
    const out = new Map<string, Prefix>();
    const path = new Set([...visiting, origin.node]);
    for (const mount of mounts) {
      // A router mounted below itself would produce endless paths.
      if (path.has(mount.parent.node)) continue;
      for (const parent of this.prefixesOf(mount.parent, path)) {
        const prefix: Prefix = {
          path:
            mount.prefix === undefined
              ? parent.path
              : joinRoutePaths(parent.path, routePath(mount.prefix)),
          rooted: parent.rooted,
          ...(mount.prefix === undefined
            ? { computed: mount }
            : parent.computed
              ? { computed: parent.computed }
              : {}),
        };
        const key = `${prefix.path}|${prefix.rooted}|${prefix.computed ? 'computed' : ''}`;
        if (out.size < MAX_PREFIXES && !out.has(key)) out.set(key, prefix);
      }
    }
    const result = [...out.values()];
    if (visiting.size === 0) this.cache.set(origin.node, result);
    return result;
  }
}

/**
 * Express path syntax that the shared normaliser does not know: parameter constraints such as
 * `:id(\\d+)`, named wildcards and several parameters in one segment (`:from-:to`).
 */
export function routePath(raw: string): string {
  const segments = raw
    .slice(0, 2000)
    .split('/')
    .map((segment) => {
      if (segment.startsWith('*') || segment === '(.*)') return '*';
      return segment.includes(':') ? ':param' : segment;
    });
  return normalizeRoutePath(segments.join('/'));
}
