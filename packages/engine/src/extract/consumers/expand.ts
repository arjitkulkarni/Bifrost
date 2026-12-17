import ts from 'typescript6';
import type { HttpMethod } from '@bifrost/shared';
import { isFunctionNode, memberAccess, snippet, unwrap, type FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { isCutShort } from '../core/references';
import type { TemplateEvaluator } from '../core/templates';
import type { Env } from '../core/values';
import { methodsFrom, type ClientCall } from './clients';
import type { CallFrame } from './flowState';
import { rawUrlText, wholeUnknown, UrlCompiler, withBase } from './urls';

/**
 * Finds the place where a request's path is decided.
 *
 * `fetch(BASE + path)` inside `request(path)` says nothing by itself; the requests are the calls
 * `request('/users/1')`. Starting at the client call, this climbs through as many local wrappers
 * as needed until the path is known, keeping the chain of calls so the response can be followed
 * back out the same way.
 */

export interface Request {
  client: ClientCall;
  /** The call that decides the path; its file is the consumer. */
  site: ts.CallExpression;
  method: HttpMethod;
  path: string;
  hadBaseUrlPrefix: boolean;
  rawUrl: string;
  /** Wrappers between the client call (innermost) and `site`. */
  frame?: CallFrame;
}

interface Step {
  fn: FunctionNode;
  site: ts.CallExpression;
  args: readonly ts.Expression[];
  wrap: readonly string[];
  closure?: Env;
}

const MAX_WRAPPERS = 6;
const MAX_REQUESTS_PER_CLIENT = 3000;

export class RequestExpander {
  private readonly compiler: UrlCompiler;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
  ) {
    this.compiler = new UrlCompiler(ctx.config?.api.baseUrlIdentifiers);
  }

  expand(client: ClientCall): Request[] {
    const out: Request[] = [];
    this.climb(client, [], out);
    if (out.length >= MAX_REQUESTS_PER_CLIENT) this.reportTooMany(client.call);
    return out;
  }

  /** `steps` is ordered from the innermost wrapper outwards. */
  private climb(origin: ClientCall, steps: readonly Step[], out: Request[]): void {
    if (out.length >= MAX_REQUESTS_PER_CLIENT) return;
    const env = this.environment(steps);
    const outer = steps.at(-1);
    const site = outer?.site ?? origin.call;
    const { client, rest } = this.withRestArguments(origin, steps);
    if (rest) {
      this.climbCallers(origin, steps, rest, out);
      return;
    }
    const results = this.templates
      .evaluate(client.url, client.urlEnv ?? env)
      .flatMap(
        (url) =>
          wholeUnknown(url) ??
          withBase(client.base, [url]).map((t) => this.compiler.compile(t, client.hiddenBase)),
      );
    const wrappers = new Set<ts.ParameterDeclaration>();
    let isKnown = false;

    const paths = new Map<string, { path: string; hadBaseUrlPrefix: boolean }>();
    for (const result of results) {
      if (result.kind === 'path') paths.set(`${result.path}|${result.hadBaseUrlPrefix}`, result);
      else if (result.kind === 'wrapper') wrappers.add(result.param);
      else if (result.kind === 'external') {
        isKnown = true;
        this.reportExternal(client, site, result.host);
      }
    }
    if (paths.size > 0) {
      isKnown = true;
      this.emit(client, steps, env, site, [...paths.values()], out);
    }
    for (const param of wrappers) {
      if (this.climbCallers(origin, steps, param, out)) isKnown = true;
    }
    if (!isKnown || results.some((r) => r.kind === 'dynamic'))
      this.reportDynamic(site, outer ? (outer.args[0] ?? client.url) : client.url);
  }

  /** The path is an argument of `param`'s function, so its callers decide it. */
  private climbCallers(
    client: ClientCall,
    steps: readonly Step[],
    param: ts.ParameterDeclaration,
    out: Request[],
  ): boolean {
    const fn = param.parent;
    if (!isFunctionNode(fn) || steps.length >= MAX_WRAPPERS) return false;
    if (steps.some((s) => s.fn === fn)) return false;
    for (const caller of this.callersOf(fn)) this.climb(client, [...steps, caller], out);
    // A wrapper nobody calls yet sends no request, so there is nothing to report.
    return true;
  }

  /**
   * `(...args) => fetch(...args)`: URL and options are whatever the caller passed. Returns the
   * client with the caller's arguments in place, or the rest parameter whose callers come next.
   */
  private withRestArguments(
    client: ClientCall,
    steps: readonly Step[],
  ): { client: ClientCall; rest?: ts.ParameterDeclaration } {
    const passed = this.passedArguments([client.url], 0, steps);
    if ('rest' in passed) return { client, rest: passed.rest };
    const [url, ...others] = passed.args;
    // Options written next to the URL win; otherwise they are the caller's second argument.
    const own = client.options && passed.level === 0 ? [client.options] : others;
    const given = this.passedArguments(own, passed.level, steps);
    if ('rest' in given) return { client, rest: given.rest };
    if (!url || given.level === 0) return { client };

    const { url: _url, options: _options, optionsEnv: _env, ...common } = client;
    const urlEnv = this.environment(steps.slice(passed.level));
    const optionsEnv = this.environment(steps.slice(given.level));
    const options = given.args[0];
    return {
      client: {
        ...common,
        url,
        ...(urlEnv ? { urlEnv } : {}),
        ...(options ? { options, ...(optionsEnv ? { optionsEnv } : {}) } : {}),
      },
    };
  }

  /** Replace a leading `...args` by what the caller `level` steps further out passed for it. */
  private passedArguments(
    initial: readonly ts.Expression[],
    from: number,
    steps: readonly Step[],
  ): { args: readonly ts.Expression[]; level: number } | { rest: ts.ParameterDeclaration } {
    let args = initial;
    let level = from;
    while (args[0] && ts.isSpreadElement(args[0])) {
      const param = this.restParameter(args[0].expression);
      if (!param) break;
      const step = steps[level];
      if (!step) return { rest: param };
      if (step.fn !== param.parent) break;
      args = step.args.slice(step.fn.parameters.indexOf(param));
      level++;
    }
    return { args, level };
  }

  private restParameter(expr: ts.Expression): ts.ParameterDeclaration | undefined {
    const inner = unwrap(expr);
    if (!ts.isIdentifier(inner)) return undefined;
    const declaration = this.ctx.checker.getSymbolAtLocation(inner)?.valueDeclaration;
    return declaration && ts.isParameter(declaration) && declaration.dotDotDotToken
      ? declaration
      : undefined;
  }

  private emit(
    client: ClientCall,
    steps: readonly Step[],
    env: Env | undefined,
    site: ts.CallExpression,
    paths: ReadonlyArray<{ path: string; hadBaseUrlPrefix: boolean }>,
    out: Request[],
  ): void {
    const methods = methodsFrom(this.ctx, client, env);
    if (!methods) {
      this.ctx.sink.add(
        'warning',
        'dynamic_url',
        `The HTTP method of the request to ${paths[0]!.path} is computed, so the call was not mapped.`,
        this.ctx.program.locate(site),
      );
      return;
    }
    const frame = this.frames(steps);
    const rawUrl = rawUrlText(steps.at(-1)?.args[0] ?? client.url);
    for (const method of methods) {
      for (const path of paths)
        out.push({ client, site, method, ...path, rawUrl, ...(frame ? { frame } : {}) });
    }
  }

  /** Arguments of every wrapper, resolved from the outermost call inwards. */
  private environment(steps: readonly Step[]): Env | undefined {
    let env: Env | undefined;
    for (let i = steps.length - 1; i >= 0; i--) {
      const { fn, site, args, closure } = steps[i]!;
      // `this.request(path)` in a client class needs the instance that the outer call was made on.
      const bound = this.ctx.values.resolve(site.expression, env).find((v) => v.node === fn)?.env;
      env = this.ctx.values.bind(fn, args, env, bound ?? closure);
    }
    return env;
  }

  private frames(steps: readonly Step[]): CallFrame | undefined {
    let frame: CallFrame | undefined;
    for (let i = steps.length - 1; i >= 0; i--) {
      const { fn, site, wrap } = steps[i]!;
      frame = { fn, site, wrap, ...(frame ? { up: frame } : {}) };
    }
    return frame;
  }

  private callersOf(fn: FunctionNode): Step[] {
    const out: Step[] = [];
    const references = this.ctx.references.ofFunction(fn);
    if (isCutShort(references)) this.reportTooMany(fn);
    for (const reference of references) {
      const call = reference.parent;
      if (!ts.isCallExpression(call)) continue;
      const closure = this.ctx.values.resolve(reference).find((v) => v.node === fn)?.env;
      const step = { fn, site: call, ...(closure ? { closure } : {}) };
      if (call.expression === reference) out.push({ ...step, args: call.arguments, wrap: [] });
      else if (call.arguments[1] === reference && /^useSWR/.test(calleeName(call))) {
        // `useSWR('/api/users', fetcher)` calls `fetcher('/api/users')` and returns it as `data`.
        out.push({ ...step, args: swrKey(call.arguments[0]!), wrap: ['data'] });
      }
    }
    return out;
  }

  private reportExternal(client: ClientCall, site: ts.CallExpression, host: string): void {
    if (host.endsWith(':')) return; // data:, blob: and similar are not requests to a service
    this.ctx.sink.add(
      'info',
      'dynamic_url',
      `A ${client.method ?? 'request'} call goes to ${host} and was treated as a third-party API. If it is one of your services, add its base URL constant to api.baseUrlIdentifiers.`,
      this.ctx.program.locate(site),
    );
  }

  private reportTooMany(node: ts.Node): void {
    this.ctx.sink.add(
      'warning',
      'unknown_consumer_type',
      'So many requests go through this function that not all of them were analysed.',
      this.ctx.program.locate(node),
    );
  }

  private reportDynamic(site: ts.CallExpression, url: ts.Expression): void {
    this.ctx.sink.add(
      'warning',
      'dynamic_url',
      `The URL of a request is computed (${snippet(url, 80)}), so the endpoint it uses is not known.`,
      this.ctx.program.locate(site),
    );
  }
}

const calleeName = (call: ts.CallExpression): string => {
  const callee = unwrap(call.expression);
  return memberAccess(callee)?.name ?? (ts.isIdentifier(callee) ? callee.text : '');
};

/** SWR keys: `'/users'`, `() => '/users'`, `['/users', token]`, `id ? '/users/1' : null`. */
function swrKey(expr: ts.Expression): ts.Expression[] {
  let key = unwrap(expr);
  if (ts.isArrowFunction(key) && !ts.isBlock(key.body)) key = unwrap(key.body);
  if (ts.isConditionalExpression(key) && unwrap(key.whenFalse).kind === ts.SyntaxKind.NullKeyword)
    key = unwrap(key.whenTrue);
  return ts.isArrayLiteralExpression(key) ? [...key.elements] : [key];
}
