import ts from 'typescript6';
import { HTTP_METHODS, type HttpMethod } from '@bifrost/shared';
import { isFunctionNode, lastName, memberAccess, unwrap } from '../core/ast';
import { constantsFrom } from '../core/constants';
import { guardedCall, type ExtractContext } from '../core/context';
import type { Template, TemplateEvaluator } from '../core/templates';
import { externalMember, type Env } from '../core/values';
import { RouterFinder } from '../endpoints/routers';
import { ClientInstances, HTTP_PACKAGES, type Instance } from './clientInstances';
import { Interceptors } from './interceptors';

/**
 * Recognises the calls that actually leave the process: fetch, axios (also instances) and the
 * client identifiers named in bifrost.config.json. Functions built on top of them are not listed
 * here; they are followed separately, which is how a typed `api.get<User>('/users/1')` is found.
 */

/**
 * What the call resolves to. `unknown`: a client whose source is not available. `transformed`:
 * something made from the body, whose fields need not be those of the API.
 */
export type ClientResult = 'response' | 'axios' | 'body' | 'swr' | 'unknown' | 'transformed';

export interface ClientCall {
  call: ts.CallExpression;
  result: ClientResult;
  url: ts.Expression;
  urlEnv?: Env;
  /** Fixed by the method name (`axios.post`), otherwise read from `options`. */
  method?: HttpMethod;
  options?: ts.Expression;
  optionsEnv?: Env;
  /** Templates of a configured base URL (`axios.create({ baseURL })`). */
  base?: Template[];
  /** The client may prepend a base URL that is not visible here. */
  hiddenBase: boolean;
  /** Names that lead to the part of the body which the client returns, outermost first. */
  inside?: ts.Node[];
}

const VERBS: ReadonlyMap<string, HttpMethod | undefined> = new Map<string, HttpMethod | undefined>([
  ['get', 'GET'],
  ['post', 'POST'],
  ['put', 'PUT'],
  ['patch', 'PATCH'],
  ['delete', 'DELETE'],
  ['del', 'DELETE'],
  ['head', 'HEAD'],
  ['options', 'OPTIONS'],
  ['request', undefined],
]);
const DEFAULT_CLIENTS = ['fetch', 'axios', 'api', 'http', 'client'];
const FETCH_PACKAGES = new Set([
  'node-fetch',
  'cross-fetch',
  'isomorphic-fetch',
  'isomorphic-unfetch',
  'undici',
  'whatwg-fetch',
]);
/** `useFetch('/api/users')` of Nuxt and others: what the result looks like differs. */
const HOOKS = /^use(?:Lazy)?(?:Fetch|Axios)$/;
/** `ky('/api/users').json()` */
const CALLABLE_PACKAGES = new Set(['ky', 'got']);
/** Packages whose `get(...)`/`post(...)` look like HTTP requests but are servers, mocks or stores. */
const NOT_A_CLIENT =
  /^(?:node:)?(?:https?|http2|net|fs|express|router|fastify|koa.*|@koa\/.*|msw|msw\/.*|nock|supertest|redis|ioredis|@redis\/.*|pg|mysql2?|mongodb|mongoose|@prisma\/.*|lru-cache|config|lodash.*|i18next)$/;

export class ClientFinder {
  private readonly clients: ReadonlySet<string>;
  private readonly routers: RouterFinder;
  private readonly interceptors: Interceptors;
  private readonly instances: ClientInstances;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
  ) {
    this.clients = new Set(ctx.config?.api.clients ?? DEFAULT_CLIENTS);
    this.routers = new RouterFinder(ctx);
    this.interceptors = new Interceptors(ctx);
    this.instances = new ClientInstances(ctx, templates);
  }

  find(): ClientCall[] {
    const out: ClientCall[] = [];
    for (const call of this.ctx.index.calls) {
      if (call.arguments.length === 0) continue;
      guardedCall(this.ctx, call, () => {
        const found = this.classify(call);
        if (found) out.push(found.result === 'axios' ? this.intercepted(found) : found);
      });
    }
    return out;
  }

  /** The same request with the result that the interceptors of its client leave to the caller. */
  private intercepted(found: ClientCall): ClientCall {
    const callee = unwrap(found.call.expression);
    const access = memberAccess(callee);
    const effect = this.interceptors.on(access && VERBS.has(access.name) ? access.target : callee);
    if (!effect) return found;
    return effect.kind === 'body'
      ? { ...found, result: 'body', inside: effect.inside }
      : { ...found, result: 'transformed' };
  }

  private classify(call: ts.CallExpression): ClientCall | undefined {
    const callee = unwrap(call.expression);
    const url = call.arguments[0]!;
    const options = call.arguments[1];
    const base = { call, hiddenBase: false, ...this.requestParts(url, options) };
    if (ts.isIdentifier(callee)) {
      const values = this.ctx.values.resolve(callee);
      if (callee.text === 'fetch' && (this.isGlobal(callee) || this.isInjected(callee)))
        return { ...base, result: 'response' };
      if (callee.text === '$fetch' && this.isGlobal(callee)) return { ...base, result: 'body' };
      const external = values.find((v) => v.external)?.external;
      if (external) {
        if (FETCH_PACKAGES.has(external.module)) return { ...base, result: 'response' };
        if (external.module === 'axios' && externalMember(external) === '')
          return this.fromConfig(call, { hiddenBase: false });
        if (external.module === 'swr' && call.arguments.length === 1) {
          return { ...base, result: 'swr', method: 'GET', hiddenBase: true };
        }
        if (external.module === 'ofetch') return { ...base, result: 'body' };
        if (CALLABLE_PACKAGES.has(external.module) && this.looksLikeUrl(url))
          return { ...base, result: 'unknown' };
        if (NOT_A_CLIENT.test(external.module)) return undefined;
      }
      const instance = this.instances.of(values);
      if (instance) return this.fromConfig(call, instance);
      const isLocal = values.some((v) => isFunctionNode(v.node));
      if (HOOKS.test(callee.text) && !isLocal && this.looksLikeUrl(url))
        return { ...base, result: 'unknown', hiddenBase: true };
      if (!this.clients.has(callee.text) || isLocal || callee.text === 'fetch') return undefined;
      return this.looksLikeUrl(url) ? { ...base, result: 'unknown', hiddenBase: true } : undefined;
    }
    const access = memberAccess(callee);
    if (!access) return undefined;
    if (access.name === 'fetch') {
      const target = unwrap(access.target);
      const isWindow = ts.isIdentifier(target) && /^(?:window|globalThis|self)$/.test(target.text);
      return isWindow ? { ...base, result: 'response' } : undefined;
    }
    return VERBS.has(access.name) ? this.classifyMethod(call, access) : undefined;
  }

  /** `fetch(url, init)`, where `url` may be a `new Request(url, init)` that holds both. */
  private requestParts(
    url: ts.Expression,
    options: ts.Expression | undefined,
  ): Pick<ClientCall, 'url' | 'options'> {
    const request = this.ctx.values.resolve(url).find((v) => ts.isNewExpression(v.node))?.node as
      ts.NewExpression | undefined;
    const [inner, init] =
      request && lastName(request.expression) === 'Request' ? (request.arguments ?? []) : [];
    const effective = options ?? init;
    return { url: inner ?? url, ...(effective ? { options: effective } : {}) };
  }

  private classifyMethod(
    call: ts.CallExpression,
    access: { target: ts.Expression; name: string },
  ): ClientCall | undefined {
    const url = call.arguments[0]!;
    const method = VERBS.get(access.name);
    const values = this.ctx.values.resolve(access.target);
    const external = values.find((v) => v.external)?.external;
    const isAxios =
      external?.module === 'axios' && ['', 'Axios'].includes(externalMember(external));
    const instance = isAxios
      ? { hiddenBase: false, ...this.instances.defaultBase() }
      : this.instances.of(values);
    if (instance) {
      if (method === undefined) return this.fromConfig(call, instance);
      return { call, url, result: 'axios', method, ...instance };
    }
    const origin = external?.module ?? this.instances.creatorModule(values);
    if (origin !== undefined && NOT_A_CLIENT.test(origin)) return undefined;
    const name = lastName(access.target);
    const isHttpPackage = external !== undefined && HTTP_PACKAGES.has(external.module);
    if (!isHttpPackage && (name === undefined || !this.clients.has(name))) return undefined;
    // A method implemented in the repository is followed through its body instead.
    if (this.ctx.values.functionsOf(call.expression).length > 0) return undefined;
    if (this.routers.originsOf(access.target).length > 0 || this.hasLibraryType(access.target))
      return undefined;
    if (!this.looksLikeUrl(url)) return undefined;
    if (method === undefined) {
      return {
        call,
        url,
        result: 'unknown',
        hiddenBase: true,
        ...(call.arguments[1] ? { options: call.arguments[1] } : {}),
      };
    }
    return { call, url, result: 'unknown', method, hiddenBase: true };
  }

  /** `axios(config)`, `axios(url, config)` and `axios.request(config)`. */
  private fromConfig(call: ts.CallExpression, instance: Instance): ClientCall | undefined {
    const first = call.arguments[0]!;
    const values = this.ctx.values.resolve(first);
    // `return http(error.config)` sends a request again that is known from where it was made.
    const isReplay = [first, ...values.map((v) => v.node)].some((node) => {
      const access = memberAccess(node);
      return access?.name === 'config' && access.target.kind !== ts.SyntaxKind.ThisKeyword;
    });
    if (isReplay) return undefined;
    const config = values.find((v) => ts.isObjectLiteralExpression(v.node));
    if (!config) {
      const options = call.arguments[1];
      return { call, result: 'axios', url: first, ...instance, ...(options ? { options } : {}) };
    }
    const url = this.instances.property(config, 'url');
    if (!url) return undefined;
    const base = this.instances.property(config, 'baseURL');
    return {
      call,
      result: 'axios',
      url: url.node,
      ...(url.env ? { urlEnv: url.env } : {}),
      options: config.node as ts.Expression,
      ...(config.env ? { optionsEnv: config.env } : {}),
      ...instance,
      ...(base ? { base: this.templates.evaluate(base.node, base.env) } : {}),
    };
  }

  /** `export async function load({ fetch })`: the framework passes its own `fetch`. */
  private isInjected(id: ts.Identifier): boolean {
    const declaration = this.ctx.checker.getSymbolAtLocation(id)?.valueDeclaration;
    if (!declaration || !ts.isBindingElement(declaration) || declaration.initializer) return false;
    const param = declaration.parent.parent;
    if (!ts.isParameter(param) || !isFunctionNode(param.parent)) return false;
    return this.ctx.references.ofFunction(param.parent).length === 0;
  }

  private isGlobal(id: ts.Identifier): boolean {
    const declarations = this.ctx.checker.getSymbolAtLocation(id)?.declarations ?? [];
    return declarations.every((d) => this.ctx.program.isLibNode(d));
  }

  /** `cache.get(key)` on a Map is not a request, whatever the variable is called. */
  private hasLibraryType(expr: ts.Expression): boolean {
    const declaration = this.ctx.checker.getTypeAtLocation(expr).getSymbol()?.declarations?.[0];
    return declaration !== undefined && this.ctx.program.isLibNode(declaration);
  }

  /** For clients we cannot see, the argument itself must look like a URL: `client.get('user:1')` may be Redis. */
  private looksLikeUrl(expr: ts.Expression): boolean {
    return this.templates.evaluate(expr).some((t) => {
      const first = t.find((p) => p.kind !== 'text' || p.text !== '');
      return (
        first !== undefined && (first.kind === 'text' ? /^(?:\/|https?:)/.test(first.text) : true)
      );
    });
  }
}

/**
 * HTTP method given through an options object. Undefined when it is computed: assuming GET would
 * link the call to the wrong endpoint.
 */
export function methodsFrom(
  ctx: ExtractContext,
  client: ClientCall,
  env?: Env,
): HttpMethod[] | undefined {
  if (client.method) return [client.method];
  if (!client.options) return ['GET'];
  const out = new Set<HttpMethod>();
  const values = ctx.values.resolve(client.options, client.optionsEnv ?? env);
  for (const value of values) {
    if (value.absent || value.node.kind === ts.SyntaxKind.NullKeyword) {
      out.add('GET');
      continue;
    }
    const { known, complete } = constantsFrom(ctx, ctx.values.member(value, 'method'));
    if (!complete) return undefined;
    for (const constant of known) {
      const method = constant === undefined ? 'GET' : String(constant).toUpperCase();
      if (!HTTP_METHODS.includes(method as HttpMethod)) return undefined;
      out.add(method as HttpMethod);
    }
  }
  return out.size > 0 ? [...out].sort() : undefined;
}
