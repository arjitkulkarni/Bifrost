import ts from 'typescript6';
import { normalizeRoutePath } from '../../util/paths';
import type { Part, Template } from '../core/templates';

/** Turns a symbolic URL into a route path, or says why that is not possible. */

export type UrlResult =
  | { kind: 'path'; path: string; hadBaseUrlPrefix: boolean }
  /** The path is chosen by whoever calls the enclosing function. */
  | { kind: 'wrapper'; param: ts.ParameterDeclaration }
  | { kind: 'external'; host: string }
  | { kind: 'dynamic' };

const DEFAULT_BASE_NAMES = ['API_URL', 'API_BASE', 'BASE_URL', 'apiUrl', 'baseUrl'];
const BASE_LIKE =
  /url|uri|base|host|origin|endpoint|api|server|root|prefix|domain|gateway|backend/i;
const PATH_LIKE =
  /^(?:path|pathname|url|uri|endpoint|route|resource|href|input|target)$|(?:Path|Url|URL|Uri|Endpoint|Route)$/;
const QUERY_LIKE =
  /^(?:q|qs|query|search|params?|filters?|suffix)$|(?:Query|Params|Search|QueryString|Qs)$|^(?:build|to|make|get|serialize|stringify)?(?:Query|Qs|Search)\w*$/i;
const LOCAL_HOST =
  /^(?:localhost|127\.\d+\.\d+\.\d+|0\.0\.0\.0|\[::1?\]|host\.docker\.internal|[\w-]+\.local(?:host)?)(?::\d*)?$/i;
/** Stands for one unknown value; `normalizeRoutePath` turns such segments into ":param". */
const GAP = '${}';

export class UrlCompiler {
  private readonly trusted: ReadonlySet<string>;

  constructor(baseUrlIdentifiers: readonly string[] | undefined) {
    this.trusted = new Set(baseUrlIdentifiers ?? DEFAULT_BASE_NAMES);
  }

  compile(input: Template, hiddenBase: boolean): UrlResult {
    const parts = input.filter((p) => p.kind !== 'text' || p.text !== '');
    let text = '';
    let hadBase = hiddenBase;
    let trusted = false;
    let isStripped = false;
    /** Still before the first piece of real path: base URLs and separators. */
    let leading = true;

    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]!;
      if (part.kind === 'text') {
        const isBase = (part.names ?? []).some((n) => this.trusted.has(n) || BASE_LIKE.test(n));
        trusted ||= (part.names ?? []).some((n) => this.trusted.has(n));
        text += part.text;
        if (leading && !isBase && pathAfterOrigin(part.text).replace(/\//g, '') !== '')
          leading = false;
        continue;
      }
      if (part.kind === 'env') {
        if (leading) {
          hadBase = isStripped = true;
          text = '';
        } else text += GAP;
        continue;
      }
      // `'/api/users/' + id` is a parameter after a path, even when a constant held the path.
      const isSegment = /[^/]\/$/.test(pathAfterOrigin(text)) && !PATH_LIKE.test(part.name ?? '');
      if (leading && !isSegment && !inAuthority(text)) {
        const kind = leadingGap(part, parts.slice(i + 1), this.trusted);
        if (kind === 'wrapper' && part.kind === 'param')
          return { kind: 'wrapper', param: part.param };
        if (kind !== 'base') return { kind: 'dynamic' };
        hadBase = isStripped = true;
        text = '';
        continue;
      }
      const isLast = i === parts.length - 1;
      const glued = !text.endsWith('/') && !inAuthority(text);
      if (isLast && glued && QUERY_LIKE.test(part.name ?? '')) continue; // `/users${query}`
      if (isLast && part.kind === 'param' && PATH_LIKE.test(part.name))
        return { kind: 'wrapper', param: part.param };
      text += GAP;
    }
    // After a stripped base, `//users` is a doubled separator and not a protocol-relative host.
    return finish(isStripped ? text.replace(/^\/+/, '/') : text, hadBase, trusted);
  }
}

/** `https://host:3000/api` → `/api`; text without an origin is returned unchanged. */
const pathAfterOrigin = (text: string): string =>
  text.replace(/^[a-z][a-z0-9+.-]*:\/\/[^/?#]*/i, '');

/** Is the text so far an unfinished origin such as `http://` or `https://api.`? */
const inAuthority = (text: string): boolean => /^[a-z][a-z0-9+.-]*:\/\/[^/?#]*$/i.test(text);

/** Meaning of an unknown value at the very start of a URL. */
function leadingGap(
  part: Exclude<Part, { kind: 'text' }>,
  rest: readonly Part[],
  trusted: ReadonlySet<string>,
): 'base' | 'wrapper' | 'dynamic' {
  const name = part.name ?? '';
  const isBase = trusted.has(name) || BASE_LIKE.test(name);
  const next = rest[0];
  if (!next) return part.kind === 'param' ? 'wrapper' : 'dynamic';
  if (next.kind === 'text') {
    // `${baseUrl}/users`: whatever comes before a literal path is where the API lives.
    if (!/^\/[^?#]/.test(next.text) && !(next.text === '/' && rest.length > 1)) {
      return part.kind === 'param' ? 'wrapper' : 'dynamic';
    }
    return isBase || part.kind === 'param' ? 'base' : 'dynamic';
  }
  return isBase ? 'base' : part.kind === 'param' ? 'wrapper' : 'dynamic';
}

function finish(text: string, hadBase: boolean, trusted: boolean): UrlResult {
  let rest = text;
  let hadBaseUrlPrefix = hadBase;
  const origin = /^(?:([a-z][a-z0-9+.-]*):)?\/\/([^/?#]*)/i.exec(text);
  if (origin) {
    const host = origin[2]!;
    if (origin[1] && !/^(?:https?|wss?)$/i.test(origin[1]))
      return { kind: 'external', host: `${origin[1]}:` };
    rest = text.slice(origin[0].length);
    if (host.includes(GAP) || trusted) hadBaseUrlPrefix = true;
    else if (!LOCAL_HOST.test(host)) return { kind: 'external', host };
  } else if (/^(?:data|blob|mailto|tel|file|javascript):/i.test(text)) {
    return { kind: 'external', host: text.slice(0, text.indexOf(':') + 1) };
  }
  const path = normalizeRoutePath(rest);
  const literal = path.split('/').some((s) => s !== '' && s !== ':param' && s !== '*');
  if (!literal && !(path === '/' && !hadBaseUrlPrefix)) return { kind: 'dynamic' };
  return { kind: 'path', path, hadBaseUrlPrefix };
}

/**
 * A URL of which nothing is known. Behind a base URL it would look like one path segment, as if
 * `http.get(link)` were a request to `/api/:param`.
 */
export function wholeUnknown(url: Template): UrlResult | undefined {
  const parts = url.filter((p) => p.kind !== 'text' || p.text !== '');
  const [only] = parts;
  if (parts.length !== 1 || !only || only.kind === 'text') return undefined;
  return only.kind === 'param' ? { kind: 'wrapper', param: only.param } : { kind: 'dynamic' };
}

/** Joins a configured base URL with a request URL the way axios does. */
export function withBase(
  base: readonly Template[] | undefined,
  url: readonly Template[],
): Template[] {
  if (!base || base.length === 0) return [...url];
  const separator: Part = { kind: 'text', text: '/' };
  return url.flatMap((u) => {
    const first = u.find((p) => p.kind !== 'text' || p.text !== '');
    if (first?.kind === 'text' && /^(?:[a-z][a-z0-9+.-]*:)?\/\//i.test(first.text)) return [u];
    // Text read from `baseURL` is a base by definition, whatever the constant is called.
    return base.map((b) => [
      ...b.map((p) =>
        p.kind === 'text' ? { ...p, names: [...(p.names ?? []), 'baseUrl'] } : asBase(p),
      ),
      separator,
      ...u,
    ]);
  });
}

const asBase = (part: Part): Part =>
  part.kind === 'dynamic' || part.kind === 'param'
    ? { kind: 'env', name: part.name ?? 'baseURL' }
    : part;

/** Source text of the URL for display, without quotes. */
export function rawUrlText(expr: ts.Expression): string {
  const text = expr.getText().replace(/\s+/g, ' ');
  const bare = /^(['"`])([\s\S]*)\1$/.exec(text)?.[2] ?? text;
  return bare.length > 200 ? `${bare.slice(0, 199)}…` : bare;
}
