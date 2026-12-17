import ts from 'typescript6';
import { isFunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import {
  calleeNames,
  CALL_OPTIONS,
  PREFETCH,
  QUERY_CALL,
  QUERY_HOOK,
  QUERY_OPTIONS,
} from './callNames';
import type { ResponseFlow } from './flow';
import type { FlowState } from './flowState';
import { OptionReader, type Options, type OptionValue } from './queryOptions';

/**
 * Responses in query libraries (React Query, SWR and hooks named like theirs). Besides `data`, the
 * functions in the options see the response: `select`, `onSuccess`, `getNextPageParam`. A cursor
 * that only `getNextPageParam` reads is as much a part of the contract as a field on the page.
 */

/** One page, then all pages. */
const PAGE_CALLBACKS = ['getNextPageParam', 'getPreviousPageParam'];
/** Get the query (`query.state.data`) or, in older versions, the data itself. */
const STATE_CALLBACKS = [
  'enabled',
  'refetchInterval',
  'refetchOnMount',
  'refetchOnReconnect',
  'refetchOnWindowFocus',
  'staleTime',
];
const RESULT_CALLBACKS = ['onSuccess', 'onSettled'];

const within = (state: FlowState, ...names: string[]): FlowState => ({
  ...state,
  wrap: [...names, ...state.wrap],
});

export class QueryHooks {
  private readonly options: OptionReader;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly flow: ResponseFlow,
  ) {
    this.options = new OptionReader(ctx);
  }

  /** `useQuery({ queryFn, select })`, `useMutation({ mutationFn, onSuccess })`, `queryOptions(...)`. */
  withOptions(call: ts.CallExpression, node: ts.Expression, state: FlowState): void {
    const { name } = calleeNames(call);
    const [marker, ...wrap] = state.wrap;
    const body: FlowState = { ...state, wrap };
    if (PREFETCH.test(name)) return;
    if (QUERY_OPTIONS.test(name)) {
      const isSelected = marker !== '@selected' && this.callbacks(call, [node], body, marker!);
      // With `select`, callers see what it returns instead (marker `@selected`).
      return isSelected ? undefined : this.flow.enqueue(call, state);
    }
    if (marker === '@selected') return this.result(call, body);
    if (QUERY_CALL.test(name)) return this.flow.enqueue(call, this.pagesOf(call, body));
    // Only the hooks of query libraries are known to return the result as `data`.
    if (!QUERY_HOOK.test(name)) this.flow.escape(body);
    if (/^use[A-Z]/.test(name)) this.enter(call, [node], body, marker!);
  }

  /** The function that loads the data is an argument: `useQuery(key, getUser, options)`. */
  withFunction(call: ts.CallExpression, body: FlowState): void {
    const { name } = calleeNames(call);
    const options = call.arguments.filter((argument) => !this.isKeyOrFunction(argument));
    this.enter(call, options, body, /Mutation/.test(name) ? '@mutation' : '@query');
  }

  /** `mutate(values, { onSuccess: (user) => … })` */
  withCallOptions(call: ts.CallExpression, body: FlowState): void {
    this.callbacks(call, call.arguments.slice(1), body, '@mutation');
  }

  /** `onSaved(user)` in a component: the function is what `<Form onSaved={…} />` gives it. */
  withPassedFunction(call: ts.CallExpression, position: number, state: FlowState): boolean {
    const given = this.options.passedFor(call.expression);
    for (const value of given ?? []) this.bind(call, value, position, state);
    return given !== undefined;
  }

  private enter(
    call: ts.CallExpression,
    options: readonly ts.Expression[],
    body: FlowState,
    marker: string,
  ): void {
    if (/^useSWRInfinite/.test(calleeNames(call).name) && call.arguments[0])
      this.bind(call, call.arguments[0], 1, body);
    if (this.callbacks(call, options, body, marker)) return;
    this.flow.calls.results.noteTypeArgument(call, 0, body);
    if (marker === '@mutation') {
      this.flow.enqueue(call, within(body, 'mutate', CALL_OPTIONS));
      this.flow.enqueue(call, within(body, 'mutateAsync', CALL_OPTIONS));
      this.flow.enqueue(call, within(body, 'mutateAsync', '()'));
      this.flow.enqueue(call, within(body, 'trigger', CALL_OPTIONS));
      this.flow.enqueue(call, within(body, 'trigger', '()'));
    }
    this.result(call, this.pagesOf(call, body));
  }

  private result(call: ts.CallExpression, data: FlowState): void {
    this.flow.enqueue(call, within(data, 'data'));
  }

  /** An infinite query collects the responses of all its requests. */
  private pagesOf(call: ts.CallExpression, body: FlowState): FlowState {
    const { name } = calleeNames(call);
    if (!/Infinite|infinite/.test(name)) return body;
    return /SWR/.test(name) ? within(body, '#') : within(body, 'pages', '#');
  }

  /** Give the body to the functions in the options. Returns whether one of them selects from it. */
  private callbacks(
    call: ts.CallExpression,
    expressions: readonly ts.Expression[],
    body: FlowState,
    marker: string,
  ): boolean {
    const options = this.options.read(expressions);
    const data = this.pagesOf(call, body);
    const give = (name: string, position: number, state: FlowState) => {
      const values = this.options.valuesOf(options, name);
      for (const value of values) this.bind(call, value, position, state);
      return values.length > 0;
    };
    if (options.isOpen) this.flow.escape(body);
    for (const name of RESULT_CALLBACKS) give(name, 0, data);
    if (marker === '@mutation') return false;
    for (const name of PAGE_CALLBACKS) {
      give(name, 0, body);
      give(name, 1, within(body, '#'));
    }
    give('refreshInterval', 0, data);
    for (const name of STATE_CALLBACKS) this.stateCallback(call, options, name, data);
    return give('select', 0, data);
  }

  private stateCallback(
    call: ts.CallExpression,
    options: Options,
    name: string,
    data: FlowState,
  ): void {
    for (const value of this.options.valuesOf(options, name)) {
      for (const fn of this.functionsIn(value)) {
        const param = fn.parameters[0];
        const isQuery = !!param && fn.getText().includes('.state');
        if (param) this.bind(call, value, 0, isQuery ? within(data, 'state', 'data') : data);
      }
    }
  }

  private functionsIn(value: OptionValue) {
    if (ts.isMethodDeclaration(value)) return [value];
    return this.ctx.values.functionsOf(value).map(({ fn }) => fn);
  }

  private bind(
    call: ts.CallExpression,
    value: OptionValue,
    position: number,
    state: FlowState,
    seen = new Set<ts.Node>(),
  ): void {
    if (seen.has(value)) return;
    seen.add(value);
    if (ts.isMethodDeclaration(value)) {
      const param = value.parameters[position];
      if (param) this.flow.bindName(param.name, state);
      return;
    }
    const isVisible = this.ctx.values.functionsOf(value).length > 0;
    const given = isVisible ? undefined : this.options.passedFor(value);
    if (!given) return this.flow.calls.callback(call, value, [position], state);
    for (const passed of given) this.bind(call, passed, position, state, seen);
  }

  /** `['user', id]`, `'/api/user'`, `getUser`: the other arguments of a hook. */
  private isKeyOrFunction(argument: ts.Expression): boolean {
    if (this.ctx.values.functionsOf(argument).length > 0) return true;
    return this.ctx.values
      .resolve(argument)
      .every(
        ({ node }) =>
          ts.isArrayLiteralExpression(node) ||
          ts.isStringLiteralLike(node) ||
          ts.isTemplateExpression(node) ||
          isFunctionNode(node),
      );
  }
}
