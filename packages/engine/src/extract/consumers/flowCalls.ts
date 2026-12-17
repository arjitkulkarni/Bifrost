import ts from 'typescript6';
import { isFunctionNode, memberAccess, unwrap, walk, type FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import {
  ADDS_ELEMENT,
  BUILT_IN_METHODS,
  CALL_OPTIONS,
  calleeNames,
  ELEMENT_CALLBACKS,
  ONE_ELEMENT,
  PASS_THROUGH,
  PLAIN_CLASSES,
  REDUCERS,
  SAME_ARRAY,
  SAME_TEXT,
  SCHEMA_PARSERS,
  STATE_HOLDERS,
  TEXT_USES,
  UNWRAPS_PROMISE,
  usesWhole,
} from './callNames';
import type { ResponseFlow } from './flow';
import { ResultFlow } from './flowResults';
import type { FlowState } from './flowState';
import { requiredFields } from './schemas';

/** What calls do to a tracked response: promise and array methods, hooks, state, helpers, JSX. */
export class CallFlow {
  readonly results: ResultFlow;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly flow: ResponseFlow,
  ) {
    this.results = new ResultFlow(ctx, flow);
  }

  /** `value.method(...)` where the value carries the response. */
  method(call: ts.CallExpression, name: string, state: FlowState): void {
    const callback = call.arguments[0];
    if (name === 'catch' || name === 'finally') return this.flow.enqueue(call, state);
    if (name === 'pipe') return this.results.observables.enter(call, 0, state);
    if (name === 'then' || name === 'subscribe') {
      if (callback) this.callback(call, callback, [0], state);
      return;
    }
    if (state.wrap.length === 0 && state.kind !== 'value') {
      if (state.kind === 'text') {
        if (SAME_TEXT.test(name)) this.flow.enqueue(call, state);
        else if (!TEXT_USES.test(name)) this.flow.escape(state); // taken apart by hand
        return;
      }
      if (name === 'json') {
        const body: FlowState = { ...state, kind: 'value' };
        this.results.noteTypeArgument(call, 0, body);
        return this.flow.enqueue(call, body);
      }
      if (name === 'text') return this.flow.enqueue(call, { ...state, kind: 'text' });
      if (name === 'clone') return this.flow.enqueue(call, state);
      if (state.kind === 'response') return this.flow.escape(state);
    }
    const isValue = state.kind === 'value' && state.wrap.length === 0;
    if (isValue && !BUILT_IN_METHODS.has(name)) return this.flow.escape(state);
    const element = this.flow.elementOf(state);
    if (!element) return;
    const positions = ELEMENT_CALLBACKS.get(name);
    if (positions && callback) this.callback(call, callback, positions, element);
    if (REDUCERS.test(name) && !call.arguments[1] && callback) {
      // Without an initial value the first element is the accumulator.
      this.callback(call, callback, [0], element);
    }
    if (name === 'flat') this.flow.enqueue(call, flattened(call, state));
    else if (SAME_ARRAY.test(name)) this.flow.enqueue(call, state);
    else if (ONE_ELEMENT.test(name)) this.flow.enqueue(call, element);
    else if (name === 'entries')
      this.flow.enqueue(call, { ...element, wrap: ['#', '#1', ...element.wrap] });
  }

  /** The value is an argument of a call, or is itself called when it is function-valued. */
  argument(call: ts.CallExpression, node: ts.Expression, state: FlowState): void {
    if (call.expression === node) {
      const result: FlowState = { ...state, wrap: state.wrap.slice(1) };
      if (state.wrap[0] === '()') this.flow.enqueue(call, result);
      if (state.wrap[0] === CALL_OPTIONS) this.results.queries.withCallOptions(call, result);
      return;
    }
    const position = call.arguments.indexOf(node);
    const callee = unwrap(call.expression);
    const access = memberAccess(callee);
    const { name, owner } = calleeNames(call);

    if (state.wrap[0]?.startsWith('@')) return this.results.queries.withOptions(call, node, state);
    if (owner === 'JSON') {
      if (name === 'parse' && state.kind === 'text')
        this.flow.enqueue(call, { ...state, kind: 'value' });
      else if (name === 'stringify' && state.kind === 'value')
        this.flow.enqueue(call, { ...state, kind: 'text' });
      return;
    }
    if (owner === 'Promise') return this.throughPromise(call, name, state);
    const isSame =
      PASS_THROUGH.test(name) ||
      (name === UNWRAPS_PROMISE && !access) ||
      (owner === 'Array' && name === 'from' && position === 0);
    const convert = owner === 'Array' && name === 'from' ? call.arguments[1] : undefined;
    const entry = isSame && convert ? this.flow.elementOf(state) : undefined;
    if (convert && entry) return this.callback(call, convert, [0], entry);
    if (isSame) return this.flow.enqueue(call, state);
    // What is sent on to another service may be needed there.
    if (name === 'fetch' && state.wrap.length > 0) return this.flow.escape(state);
    const holder = position === 0 && !access ? STATE_HOLDERS.get(name) : undefined;
    if (holder) return this.flow.enqueue(call, { ...state, wrap: [holder, ...state.wrap] });
    if (
      this.results.intoStateSetter(callee, state) ||
      this.intoFunctions(call, call.expression, position, state)
    )
      return;
    if (access && SCHEMA_PARSERS.test(name) && position === 0 && state.kind === 'value')
      return this.throughSchema(call, access, state);
    if (access && ADDS_ELEMENT.test(name) && ts.isIdentifier(access.target)) {
      for (const use of this.ctx.references.ofName(access.target)) {
        if (use !== access.target) this.flow.enqueue(use, { ...state, wrap: ['#', ...state.wrap] });
      }
      return;
    }
    if (usesWhole(owner, name)) return;
    if (!this.results.queries.withPassedFunction(call, position, state)) this.flow.escape(state);
  }

  /** `Promise.all([getUser(), getPosts()])` */
  private throughPromise(call: ts.CallExpression, name: string, state: FlowState): void {
    if (name === 'all' || name === 'resolve') this.flow.enqueue(call, state);
    else if (name === 'race' || name === 'any')
      this.flow.enqueue(call, this.flow.elementOf(state) ?? state);
    else if (name === 'allSettled' && state.wrap[0]?.startsWith('#')) {
      const [position, ...rest] = state.wrap;
      this.flow.enqueue(call, { ...state, wrap: [position!, 'value', ...rest] });
    } else if (name !== 'reject') this.flow.escape(state);
  }

  /** `new Person(user)`: the constructor of a local class is a function like any other. */
  construct(parent: ts.NewExpression, node: ts.Expression, state: FlowState): void {
    if (parent.expression === node) return;
    const callee = unwrap(parent.expression);
    const name = ts.isIdentifier(callee) ? callee.text : memberAccess(callee)?.name;
    if (name !== undefined && (PLAIN_CLASSES.test(name) || /(?:Error|Exception)$/.test(name)))
      return;
    const position = parent.arguments?.indexOf(node) ?? -1;
    const constructors = this.ctx.values
      .resolve(parent.expression)
      .flatMap((v) => (ts.isClassLike(v.node) ? v.node.members : []))
      .filter((m): m is ts.ConstructorDeclaration => ts.isConstructorDeclaration(m) && !!m.body);
    if (constructors.length === 0 || position < 0) return this.flow.escape(state);
    for (const fn of constructors) {
      const param = fn.parameters[position];
      const frame = param && this.results.push(fn, parent, state);
      if (!param || !frame) continue;
      this.flow.bindName(param.name, { ...state, frame });
      // `constructor(private user: User)` keeps it as `this.user`.
      if (ts.getModifiers(param)?.length) this.flow.escape(state);
    }
  }

  /** `<UserCard user={user} />` and `<UserCard {...user} />` */
  jsx(parent: ts.JsxExpression | ts.JsxSpreadAttribute, state: FlowState): void {
    const attribute: ts.Node = ts.isJsxSpreadAttribute(parent) ? parent : parent.parent;
    if (!ts.isJsxAttribute(attribute) && !ts.isJsxSpreadAttribute(attribute)) return; // a child: rendered as is
    const tag = attribute.parent.parent.tagName;
    if (ts.isJsxNamespacedName(tag)) return;
    if (ts.isIdentifier(tag) && /^[a-z]/.test(tag.text)) {
      // `<user-card user={…}>` is a custom element with code of its own.
      if (tag.text.includes('-')) this.flow.escape(state);
      return;
    }
    const wrap = ts.isJsxAttribute(attribute)
      ? [attribute.name.getText(), ...state.wrap]
      : state.wrap;
    if (this.intoContext(tag, attribute, state)) return;
    const components = this.componentsOf(tag);
    if (components.length === 0 && attributeIsData(attribute)) this.flow.escape(state);
    const { frame: _caller, ...rest } = state;
    for (const fn of components) {
      const props = fn.parameters[0];
      if (props) this.flow.bindName(props.name, { ...rest, wrap });
    }
  }

  /** `<UserContext.Provider value={user}>`: every `useContext(UserContext)` gets the value. */
  private intoContext(
    tag: ts.JsxTagNameExpression,
    attribute: ts.JsxAttribute | ts.JsxSpreadAttribute,
    state: FlowState,
  ): boolean {
    const access = memberAccess(tag);
    const context = access?.name === 'Provider' ? access.target : tag;
    if (!ts.isIdentifier(context) || !ts.isJsxAttribute(attribute)) return false;
    if (attribute.name.getText() !== 'value') return false;
    const isContext = this.ctx.values
      .resolve(context)
      .some(({ node }) => ts.isCallExpression(node) && calleeNames(node).name === 'createContext');
    if (!isContext) return false;
    const { frame: _caller, ...rest } = state;
    let readers = 0;
    for (const use of this.ctx.references.ofName(context)) {
      const call = use.parent;
      if (!ts.isCallExpression(call) || call.arguments[0] !== use) continue;
      if (!/^use(?:Context(?:Selector)?)?$/.test(calleeNames(call).name)) continue;
      readers++;
      this.flow.enqueue(call, rest);
    }
    // Nobody is seen to read it: a class component or another package may.
    if (readers === 0) this.flow.escape(state);
    return true;
  }

  /** Run a callback with the value as some of its parameters; its result becomes the call's result. */
  callback(
    call: ts.CallExpression,
    expr: ts.Expression,
    positions: readonly number[],
    state: FlowState,
  ): void {
    const functions = this.ctx.values.functionsOf(expr);
    if (functions.length === 0 && !this.results.intoStateSetter(unwrap(expr), state)) {
      const inner = unwrap(expr);
      const name = ts.isIdentifier(inner) ? inner.text : (memberAccess(inner)?.name ?? '');
      const owner = memberAccess(inner)?.target;
      if (!usesWhole(owner && ts.isIdentifier(owner) ? owner.text : undefined, name))
        this.flow.escape(state);
    }
    for (const { fn } of functions) {
      const isInline = unwrap(expr) === fn;
      const frame = isInline ? state.frame : this.results.push(fn, call, state);
      if (!isInline && !frame) continue;
      for (const position of positions) {
        const param = fn.parameters[position];
        if (param && !param.dotDotDotToken)
          this.flow.bindName(param.name, { ...state, ...(frame ? { frame } : {}) });
      }
    }
  }

  private intoFunctions(
    site: ts.CallExpression,
    callee: ts.Expression,
    position: number,
    state: FlowState,
  ): boolean {
    const functions = this.ctx.values.functionsOf(callee);
    for (const { fn } of functions) {
      const rest = fn.parameters.at(-1);
      const param = fn.parameters[position] ?? (rest?.dotDotDotToken ? rest : undefined);
      const frame = param && this.results.push(fn, site, state);
      if (!param || !frame) continue;
      const wrap = param.dotDotDotToken
        ? [`#${position - fn.parameters.indexOf(param)}`, ...state.wrap]
        : state.wrap;
      this.flow.bindName(param.name, { ...state, wrap, frame });
    }
    return functions.length > 0;
  }

  /** `UserSchema.parse(body)` returns the same fields unless the schema transforms them. */
  private throughSchema(
    call: ts.CallExpression,
    access: { target: ts.Expression; name: string },
    state: FlowState,
  ): void {
    if (state.wrap.length === 0) {
      for (const { path, nameNode } of requiredFields(this.ctx.values, access.target))
        this.flow.need(
          { ...state, path: [...state.path, ...path.slice(0, -1)] },
          path.at(-1)!,
          nameNode,
        );
    }
    let transforms = false;
    for (const value of this.ctx.values.resolve(access.target)) {
      walk(value.node, (node) => {
        const name = ts.isPropertyAccessExpression(node) ? node.name.text : '';
        if (/^(?:transform|pipe|preprocess|overwrite|codec)$/.test(name)) transforms = true;
      });
    }
    if (transforms) {
      this.flow.escape(state);
      return;
    }
    const wrap = access.name.startsWith('safe') ? ['data', ...state.wrap] : state.wrap;
    this.flow.enqueue(call, { ...state, wrap });
  }

  /** Function components behind a tag, looking through `memo(...)` and `forwardRef(...)`. */
  private componentsOf(tag: ts.JsxTagNameExpression): FunctionNode[] {
    const pending = [...this.ctx.values.resolve(tag as ts.Expression)];
    const out: FunctionNode[] = [];
    for (let i = 0; i < pending.length && i < 20; i++) {
      const { node, env } = pending[i]!;
      if (isFunctionNode(node)) out.push(node);
      else if (ts.isCallExpression(node) && node.arguments[0]) {
        pending.push(...this.ctx.values.resolve(node.arguments[0], env));
      }
    }
    return out;
  }
}

/** `[[a], [b]].flat()`: lists around the response are dropped; those inside it do not matter. */
function flattened(call: ts.CallExpression, state: FlowState): FlowState {
  const depth = call.arguments[0];
  let levels = !depth ? 1 : ts.isNumericLiteral(depth) ? Number(depth.text) : Infinity;
  let { wrap } = state;
  while (levels-- > 0 && wrap[0]?.startsWith('#') && wrap[1]?.startsWith('#'))
    wrap = ['#', ...wrap.slice(2)];
  return { ...state, wrap };
}

/** `key` and `children` are handled by the renderer, not by the component. */
const attributeIsData = (attribute: ts.JsxAttribute | ts.JsxSpreadAttribute): boolean =>
  !ts.isJsxAttribute(attribute) || !/^(?:key|children)$/.test(attribute.name.getText());
