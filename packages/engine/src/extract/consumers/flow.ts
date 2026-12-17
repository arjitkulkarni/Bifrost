import ts from 'typescript6';
import { propertyNameText, type FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { isCutShort } from '../core/references';
import { CALL_OPTIONS } from './callNames';
import { CallFlow } from './flowCalls';
import { isLeftOut, isSamePath, type FlowState, type TracedRead, type TypeRoot } from './flowState';
import { SyntaxFlow } from './flowSyntax';

/**
 * Follows a response forward through the program, from the request to every place where one of its
 * fields is read: awaits, `.then` chains, destructuring, variables, helper functions, component
 * props, React state and query hooks, across files.
 *
 * Only steps that are understood are followed. Where a part of the value disappears into code that
 * cannot be followed, the flow notes which part; it never assumes that a field was read, and never
 * that it was not.
 */

const MAX_STEPS = 6000;
const MAX_PATH = 12;
/** More lost parts than this are reported as "the whole response". */
const MAX_UNTRACED = 200;
/** What an unseen client may return around the body, like `response.status`. Never body fields. */
const RESPONSE_METADATA = /^(?:status|statusCode|statusText|headers|ok|url|config|request)$/;
const VAGUE =
  ts.TypeFlags.Any |
  ts.TypeFlags.Unknown |
  ts.TypeFlags.Never |
  ts.TypeFlags.TypeParameter |
  ts.TypeFlags.NonPrimitive |
  ts.TypeFlags.VoidLike;

export class ResponseFlow {
  readonly reads = new Map<string, TracedRead>();
  readonly roots: TypeRoot[] = [];
  /** Every value that is a part of the body, with its path. The whole body has an empty path. */
  readonly values = new Map<ts.Node, ReadonlyArray<readonly string[]>>();
  truncated = false;
  /** `.data` on an unknown client may be the body itself or a field of it. */
  ambiguousData: ts.Node | undefined;

  private readonly queue: Array<{ node: ts.Expression; state: FlowState }> = [];
  private readonly visited = new Set<string>();
  private readonly bodies = new Set<ts.Expression>();
  private readonly lost = new Map<string, readonly string[]>();
  private hasLostResponse = false;
  private readonly ids = new Map<object, number>();
  /** What calls do with the value. */
  readonly calls: CallFlow;
  private readonly syntax: SyntaxFlow;
  private steps = 0;

  constructor(private readonly ctx: ExtractContext) {
    this.calls = new CallFlow(ctx, this);
    this.syntax = new SyntaxFlow(ctx, this);
  }

  run(node: ts.Expression, state: FlowState): void {
    this.enqueue(node, state);
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      if (++this.steps > MAX_STEPS) {
        this.truncated = true;
        this.queue.length = 0;
        return;
      }
      this.syntax.process(next.node, next.state);
    }
  }

  /** Is this expression the body or a part of it? */
  readonly isBody = (node: ts.Node): boolean => this.values.has(node);

  /** Was the JSON body seen at this expression? */
  reached(node: ts.Expression): boolean {
    return this.bodies.has(node);
  }

  enqueue(node: ts.Expression, state: FlowState): void {
    const key = [
      this.id(node),
      state.kind,
      state.wrap.join('\u0000'),
      state.path.join('\u0000'),
      state.arrays,
      state.frame ? this.id(state.frame) : 0,
      state.omit ? [...state.omit].join('\u0000') : '',
      state.isError ? 1 : 0,
    ].join('\u0001');
    if (this.visited.has(key)) return;
    this.visited.add(key);
    if (state.kind === 'value' && state.wrap.length === 0) {
      if (state.path.length === 0 && !state.isError) this.bodies.add(node);
      const known = this.values.get(node) ?? [];
      if (!known.some((p) => isSamePath(p, state.path)))
        this.values.set(node, [...known, state.path]);
    }
    this.queue.push({ node, state });
  }

  /** This part of the body is handed to code that cannot be followed. */
  escape(state: FlowState): void {
    if (state.isError || state.wrap[0] === CALL_OPTIONS) return;
    if (state.kind === 'response') this.hasLostResponse = true;
    else this.lost.set(state.path.join('\u0000'), state.path);
  }

  /** Paths whose further use is not known; an empty path stands for the whole body. */
  untraced(): ReadonlyArray<readonly string[]> {
    const isWhole =
      this.truncated ||
      this.ambiguousData !== undefined ||
      this.lost.size > MAX_UNTRACED ||
      // Passing the Response to a check is harmless when its body is read elsewhere.
      (this.hasLostResponse && this.bodies.size === 0);
    if (isWhole || this.lost.has('')) return [[]];
    return [...this.lost.values()];
  }

  noteType(type: ts.Type | undefined, state: FlowState): void {
    if (
      !type ||
      state.isError ||
      state.wrap.length > 0 ||
      state.omit ||
      state.kind === 'response' ||
      state.kind === 'text'
    )
      return;
    const { checker } = this.ctx;
    let present = checker.getNonNullableType(checker.getAwaitedType(type) ?? type);
    // `ids.map((id) => getUser(id))` is a list of responses; each of them has the type in question.
    for (let i = state.arrays; i < 0; i++) {
      if (!checker.isArrayType(present)) return;
      const [element] = checker.getTypeArguments(present as ts.TypeReference);
      if (!element) return;
      present = checker.getNonNullableType(checker.getAwaitedType(element) ?? element);
    }
    const arrays = Math.max(0, state.arrays);
    if (present.flags & VAGUE) return;
    const isStructured =
      (present.flags & (ts.TypeFlags.Object | ts.TypeFlags.UnionOrIntersection)) !== 0;
    if (!isStructured && state.path.length > 0) return;
    const isKnown = this.roots.some(
      (r) => r.type === present && r.arrays === arrays && isSamePath(r.path, state.path),
    );
    if (!isKnown) this.roots.push({ type: present, path: state.path, arrays });
  }

  /** Give a declared name this value and continue at each of its uses. */
  bindName(name: ts.BindingName, state: FlowState): void {
    this.noteType(this.ctx.checker.getTypeAtLocation(name), state);
    if (ts.isIdentifier(name)) {
      const uses = this.ctx.references.ofName(name);
      if (isCutShort(uses)) this.truncated = true;
      // `export const user = await load();` is there for somebody.
      if (uses.length === 0 && this.ctx.references.isOffered(name)) this.escape(state);
      for (const use of uses) this.enqueue(use, state);
      return;
    }
    if (ts.isArrayBindingPattern(name)) {
      name.elements.forEach((element, i) => {
        if (ts.isOmittedExpression(element)) return;
        const inner = element.dotDotDotToken ? state : this.elementOf(state, i);
        if (inner) this.bindName(element.name, inner);
      });
      return;
    }
    const taken = new Set<string>();
    for (const element of name.elements) {
      if (element.dotDotDotToken) {
        this.bindName(element.name, { ...state, omit: new Set([...(state.omit ?? []), ...taken]) });
        continue;
      }
      const keyNode = element.propertyName ?? element.name;
      const key = propertyNameText(keyNode);
      if (key === undefined) {
        this.escape(state); // `const { [field]: value } = user`
        continue;
      }
      taken.add(key);
      if (ts.isIdentifier(element.name)) {
        if (isLeftOut(element, this.ctx.references.ofName(element.name).length)) continue;
      }
      const inner = this.member(state, key, keyNode, false);
      if (inner) this.bindName(element.name, inner);
    }
  }

  /** State of one member of an array or tuple; undefined when it is another tuple position. */
  elementOf(state: FlowState, index?: number): FlowState | undefined {
    const first = state.wrap[0];
    if (first === undefined) {
      return state.kind === 'value' || state.kind === 'unknown'
        ? { ...state, kind: 'value', arrays: state.arrays + 1 }
        : undefined;
    }
    if (!first.startsWith('#')) return undefined;
    const matches = index === undefined || first === '#' || first === `#${index}`;
    return matches ? { ...state, wrap: state.wrap.slice(1) } : undefined;
  }

  /** Step into a property. Records the read when the property belongs to the response body. */
  member(state: FlowState, name: string, at: ts.Node, isBuiltin: boolean): FlowState | undefined {
    if (state.wrap.length > 0) {
      return state.wrap[0] === name ? { ...state, wrap: state.wrap.slice(1) } : undefined;
    }
    if (state.kind === 'response' || state.kind === 'text') {
      if (name === 'body') this.escape(state); // read as a stream
      return undefined;
    }
    if (state.kind === 'unknown') {
      if (name === 'data' || name === 'body') {
        if (!state.isError) this.ambiguousData = at;
        return undefined;
      }
      if (RESPONSE_METADATA.test(name)) {
        // `result.status` is the HTTP status for one client and a field of the order for another.
        this.escape({ ...state, path: [name] });
        return undefined;
      }
    }
    if (isBuiltin || state.omit?.has(name)) return undefined;
    if (state.path.length >= MAX_PATH) {
      this.escape(state);
      return undefined;
    }
    return {
      kind: 'value',
      wrap: [],
      path: this.need(state, name, at),
      arrays: 0,
      ...(state.frame ? { frame: state.frame } : {}),
      ...(state.isError ? { isError: true } : {}),
    };
  }

  /** Record that the code at `at` needs this field. Returns its path. */
  need(state: FlowState, name: string, at: ts.Node): readonly string[] {
    const path = [...state.path, name];
    const location = this.ctx.program.locate(at);
    const key = `${path.join('\u0000')}|${location.file}|${location.line}|${location.column}`;
    const known = this.reads.get(key);
    if (!known || (known.isError && !state.isError))
      this.reads.set(key, { path, location, at, ...(state.isError ? { isError: true } : {}) });
    return path;
  }

  /** The value leaves `fn` as its result. */
  returnFrom(fn: FunctionNode, state: FlowState): void {
    const { frame, ...free } = state;
    if (fn.type) this.noteType(this.ctx.checker.getTypeFromTypeNode(fn.type), state);
    if (frame?.fn === fn) {
      const outside: FlowState = { ...free, ...(frame.up ? { frame: frame.up } : {}) };
      // `useSWR<User>(url, fetcher)`: the hook calls the fetcher and returns the result as `data`.
      if (frame.wrap.length > 0 && ts.isCallExpression(frame.site))
        return this.calls.results.queries.withFunction(frame.site, outside);
      return this.enqueue(frame.site, outside);
    }
    const isInline = ts.isArrowFunction(fn) || ts.isFunctionExpression(fn);
    let isFollowed = isInline && this.calls.results.functionResult(fn, state);
    const references = this.ctx.references.ofFunction(fn);
    if (isCutShort(references)) this.truncated = true;
    for (const reference of references) {
      if (this.calls.results.functionResult(reference, free)) isFollowed = true;
    }
    // Nobody in the repository calls it: a framework does, or another package.
    if (!isFollowed) this.escape(state);
  }

  private id(value: object): number {
    let id = this.ids.get(value);
    if (id === undefined) this.ids.set(value, (id = this.ids.size + 1));
    return id;
  }
}
