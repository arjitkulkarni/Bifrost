import ts from 'typescript6';
import { isFunctionNode, unwrap, unwrapAwait, type FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { returnsItsFunction } from '../core/references';
import {
  CALLS_ITS_ARGUMENT,
  calleeNames,
  IGNORES_RESULT,
  isStateSetter,
  OPTION_MARKERS,
  OPTION_CALLBACKS,
  QUERY_HOOK,
  REDUCERS,
  STATE_FROM_RESULT,
  STATE_HOLDERS,
} from './callNames';
import type { ResponseFlow } from './flow';
import type { CallFrame, FlowState } from './flowState';
import { ObservableFlow } from './observables';
import { QueryHooks } from './queryHooks';

/**
 * Follows a response that is the result of a function nobody calls directly: the function is given
 * to a query hook, an array method, a local helper, or to a package that cannot be looked into.
 */

const MAX_FRAMES = 10;

export class ResultFlow {
  readonly queries: QueryHooks;
  readonly observables: ObservableFlow;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly flow: ResponseFlow,
  ) {
    this.queries = new QueryHooks(ctx, flow);
    this.observables = new ObservableFlow(flow);
  }

  /**
   * A function whose result is the tracked value is used as `expr`: called, passed on or
   * configured. Returns whether it is known what happens with the result.
   */
  functionResult(expr: ts.Expression, state: FlowState): boolean {
    let node: ts.Expression = expr;
    while (unwrap(node.parent as ts.Expression) !== node.parent)
      node = node.parent as ts.Expression;
    const parent = node.parent;
    if (ts.isCallExpression(parent)) return this.inCall(parent, node, state);
    if (ts.isPropertyAssignment(parent) || ts.isShorthandPropertyAssignment(parent)) {
      const marker = OPTION_MARKERS.get(parent.name.getText());
      if (marker) {
        this.flow.enqueue(parent.parent, { ...state, wrap: [marker, ...state.wrap] });
        return true;
      }
      // `getNextPageParam: (last) => last.next` hands the cursor to the library, not a response.
      if (OPTION_CALLBACKS.test(parent.name.getText())) return true;
      if (!this.isHandedOut(parent.parent)) return false;
      this.flow.escape(state);
      return true;
    }
    if (ts.isJsxExpression(parent) && ts.isJsxAttribute(parent.parent)) {
      // `onClick={() => save(user)}`: React ignores what an event handler returns.
      if (!/^on[A-Z]/.test(parent.parent.name.getText())) this.flow.escape(state);
      return true;
    }
    return false;
  }

  private inCall(call: ts.CallExpression, node: ts.Expression, state: FlowState): boolean {
    if (call.expression === node) {
      this.flow.enqueue(call, state);
      return true;
    }
    const { name } = calleeNames(call);
    if (returnsItsFunction(name)) return false; // its callers are found through the wrapper
    const functions = this.ctx.values.functionsOf(call.expression);
    if (functions.length > 0) {
      for (const { fn } of functions) this.throughHelper(fn, call, node, state);
      return true;
    }
    const holder = STATE_HOLDERS.get(name);
    if (this.observables.resultOf(call, state)) return true;
    if (STATE_FROM_RESULT.test(name)) {
      this.flow.enqueue(call, { ...state, wrap: ['#0', ...state.wrap] });
      // The next call of the function gets it as the previous state.
      if (isFunctionNode(node) && node.parameters[0])
        this.flow.bindName(node.parameters[0].name, state);
    } else if (name === 'map') this.flow.enqueue(call, { ...state, arrays: state.arrays - 1 });
    else if (name === 'flatMap') this.flow.enqueue(call, state);
    else if (REDUCERS.test(name)) {
      // The result of one round is the accumulator of the next.
      this.flow.enqueue(call, state);
      if (isFunctionNode(node) && node.parameters[0])
        this.flow.bindName(node.parameters[0].name, state);
    } else if (CALLS_ITS_ARGUMENT.test(name)) this.flow.enqueue(call, state);
    else if (holder) this.flow.enqueue(call, { ...state, wrap: [holder, ...state.wrap] });
    else if (QUERY_HOOK.test(name)) this.queries.withFunction(call, state);
    else if (
      // `setUsers((previous) => [...previous, user])`
      !this.intoStateSetter(unwrap(call.expression), state) &&
      !IGNORES_RESULT.test(name)
    )
      this.flow.escape(state);
    return true;
  }

  /** `retry(() => getUser(id))`: the result appears where the helper calls its parameter. */
  private throughHelper(
    fn: FunctionNode,
    call: ts.CallExpression,
    node: ts.Expression,
    state: FlowState,
  ): void {
    const param = fn.parameters[call.arguments.indexOf(node)];
    const frame = param && this.push(fn, call, state);
    if (!param) return;
    if (!ts.isIdentifier(param.name) || param.dotDotDotToken) return this.flow.escape(state);
    if (!frame) return;
    const uses = this.ctx.references.ofName(param.name);
    const followed = uses.filter((use) => this.functionResult(use, { ...state, frame }));
    const isOnlyTested = uses.every((use) => ts.isIfStatement(use.parent));
    if (followed.length === 0 && !isOnlyTested) this.flow.escape(state);
  }

  /** Does this object, or one it is part of, end up as an argument of code outside the repository? */
  private isHandedOut(literal: ts.Expression): boolean {
    let node: ts.Node = literal;
    for (let parent = node.parent; ; parent = node.parent) {
      if (ts.isCallExpression(parent)) {
        return (
          parent.expression !== node && this.ctx.values.functionsOf(parent.expression).length === 0
        );
      }
      if (
        !ts.isObjectLiteralExpression(parent) &&
        !ts.isArrayLiteralExpression(parent) &&
        !ts.isPropertyAssignment(parent) &&
        unwrap(parent as ts.Expression) === parent
      )
        return false;
      node = parent;
    }
  }

  /** `const [user, setUser] = useState<User>()`: `setUser(value)` makes `user` the value. */
  intoStateSetter(callee: ts.Expression, state: FlowState): boolean {
    if (!ts.isIdentifier(callee)) return false;
    const setter = this.ctx.checker.getSymbolAtLocation(callee)?.valueDeclaration;
    if (!setter || !ts.isBindingElement(setter) || !ts.isArrayBindingPattern(setter.parent))
      return false;
    const pattern = setter.parent;
    const source = ts.isVariableDeclaration(pattern.parent)
      ? pattern.parent.initializer
      : undefined;
    const hook = source && unwrapAwait(source);
    if (pattern.elements[1] !== setter || !hook || !ts.isCallExpression(hook)) return false;
    const { frame: _caller, ...rest } = state;
    const { name } = calleeNames(hook);
    if (STATE_FROM_RESULT.test(name)) return this.intoReducer(hook, rest);
    if (!isStateSetter(name, callee.text)) return false;
    this.noteTypeArgument(hook, 0, rest);
    const value = pattern.elements[0];
    if (value && ts.isBindingElement(value)) this.flow.bindName(value.name, rest);
    return true;
  }

  /** `dispatch({ type: 'loaded', user })`: the reducer gets the action and returns the state. */
  private intoReducer(hook: ts.CallExpression, action: FlowState): boolean {
    const functions = hook.arguments[0] ? this.ctx.values.functionsOf(hook.arguments[0]) : [];
    for (const { fn } of functions) {
      const param = fn.parameters[1];
      if (param) this.flow.bindName(param.name, action);
    }
    return functions.length > 0;
  }

  noteTypeArgument(call: ts.CallExpression, index: number, state: FlowState): void {
    const argument = call.typeArguments?.[index];
    if (argument) this.flow.noteType(this.ctx.checker.getTypeFromTypeNode(argument), state);
  }

  /** Enter `fn` from `site`; undefined for recursion, which adds nothing new. */
  push(fn: FunctionNode, site: ts.Expression, state: FlowState): CallFrame | undefined {
    let depth = 0;
    for (let frame = state.frame; frame; frame = frame.up) {
      if (frame.fn === fn) return undefined;
      if (++depth > MAX_FRAMES) {
        this.flow.escape(state);
        return undefined;
      }
    }
    return { fn, site, wrap: [], ...(state.frame ? { up: state.frame } : {}) };
  }
}
