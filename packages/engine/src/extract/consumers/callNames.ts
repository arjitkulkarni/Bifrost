import ts from 'typescript6';
import { memberAccess, unwrap } from '../core/ast';

/** What well-known functions do with a response that is handed to them. */

/** Array methods → callback parameters that receive an element. */
export const ELEMENT_CALLBACKS = new Map<string, readonly number[]>([
  ['map', [0]],
  ['flatMap', [0]],
  ['forEach', [0]],
  ['filter', [0]],
  ['find', [0]],
  ['findLast', [0]],
  ['findIndex', [0]],
  ['findLastIndex', [0]],
  ['some', [0]],
  ['every', [0]],
  ['sort', [0, 1]],
  ['toSorted', [0, 1]],
  ['reduce', [1]],
  ['reduceRight', [1]],
]);
export const SAME_ARRAY =
  /^(?:filter|slice|sort|toSorted|reverse|toReversed|concat|splice|toSpliced|flat|values)$/;
export const ONE_ELEMENT = /^(?:find|findLast|at|pop|shift)$/;
export const REDUCERS = /^(?:reduce|reduceRight)$/;
/** Adds the value to the list the method is called on. */
export const ADDS_ELEMENT = /^(?:push|unshift)$/;

export const SCHEMA_PARSERS = /^(?:parse|parseAsync|safeParse|safeParseAsync)$/;
export const PASS_THROUGH = /^(?:freeze|seal|structuredClone|cloneDeep|toRaw|unref)$/;
/** React's `use(promise)`. As a method the name means something else, as in `app.use(x)`. */
export const UNWRAPS_PROMISE = 'use';

/** Calls that use a value as a whole without looking at particular fields. */
const WHOLE_USES = /^(?:keys|isArray|isInteger|isFinite|isNaN|is|String|Number|Boolean|fetch)$/;
const LOGGERS = /^(?:console|log|logger)$/;
export const usesWhole = (owner: string | undefined, name: string): boolean =>
  WHOLE_USES.test(name) || LOGGERS.test(owner ?? name);

/** Text of a response that is printed, compared or sent on, not taken apart. */
export const TEXT_USES = /^(?:includes|startsWith|endsWith|slice|substring|substr|at|charAt)$/;
export const SAME_TEXT = /^(?:trim|trimStart|trimEnd|toString|valueOf)$/;

/** What values of the language can do; any other method belongs to code that is not visible. */
export const BUILT_IN_METHODS: ReadonlySet<string> = new Set(
  [Object, Function, String, Number, Boolean, Array, Date, RegExp, Map, Set, Promise].flatMap(
    (type) => Object.getOwnPropertyNames(type.prototype),
  ),
);

/** Holders of one value → where the value is found in the result. */
export const STATE_HOLDERS = new Map([
  ['useState', '#0'],
  ['useImmer', '#0'],
  ['useRef', 'current'],
  ['ref', 'value'],
  ['shallowRef', 'value'],
  ['signal', 'value'],
]);

/** Classes that store or print their argument without looking at its fields. */
export const PLAIN_CLASSES = /^(?:Date|Blob|File|URL|Number|String|Boolean|RegExp)$/;

/** Hooks whose second result replaces the value: `setUser(user)`. A `dispatch(action)` does not. */
export const isStateSetter = (hook: string, setter: string): boolean =>
  /^set(?:[A-Z]|$)|^update(?:[A-Z]|$)/.test(setter) ||
  /State$|^useImmer$|Atom$|Storage$|Cookie$/.test(hook);
/** Hooks that keep what their function returns as the first result. */
export const STATE_FROM_RESULT = /^use(?:Reducer|ImmerReducer|ActionState|FormState)$/;

/** Hooks that return the awaited result of a function they are given as `data`. */
export const QUERY_HOOK = /^use\w*(?:Query|Queries|SWR\w*|Fetch|Async|Request|Mutation)$/;
export const QUERY_OPTIONS = /^(?:infiniteQ|q)ueryOptions$/;
export const QUERY_CALL = /^(?:fetch|ensure)(?:Infinite)?(?:Query|QueryData)$/;
/** Fill a cache; the readers of the cache ask for the same data with a hook. */
export const PREFETCH = /^prefetch\w*$|^usePrefetch\w*$/;
export const CALLS_ITS_ARGUMENT = /^(?:then|catch|finally|useMemo|computed|act|startSpan)$/;
/** Run a callback and ignore what it returns, or use it only as a flag or an order. */
export const IGNORES_RESULT =
  /^(?:forEach|filter|find|findLast|findIndex|findLastIndex|some|every|sort|toSorted|useEffect|useLayoutEffect|useInsertionEffect|useImperativeHandle|effect|watch|watchEffect|onMounted|setTimeout|setInterval|setImmediate|queueMicrotask|nextTick|requestAnimationFrame|requestIdleCallback|startTransition|transition|addEventListener|on|once|off|subscribe|debounce|throttle)$/;

/** Option names of query libraries → marker carried until the options object reaches the hook. */
export const OPTION_MARKERS = new Map([
  ['queryFn', '@query'],
  ['fetcher', '@query'],
  ['mutationFn', '@mutation'],
  ['select', '@selected'],
]);

/** Option functions of query libraries whose result is a cursor, a flag, or ignored. */
export const OPTION_CALLBACKS =
  /^(?:get(?:Next|Previous)PageParam|on(?:Success|Settled|Error|Mutate)|enabled|staleTime|refetch\w+|refreshInterval)$/;

/** Marks a function that gives the response to its options: `mutate(values, { onSuccess })`. */
export const CALL_OPTIONS = '(options)';

/** `a.b.c(...)` → name `c`, owner `b`; `c(...)` → name `c`. */
export function calleeNames(call: ts.CallExpression): { name: string; owner?: string } {
  const callee = unwrap(call.expression);
  const access = memberAccess(callee);
  if (!access) return { name: ts.isIdentifier(callee) ? callee.text : '' };
  const target = unwrap(access.target);
  const owner = ts.isIdentifier(target) ? target.text : memberAccess(target)?.name;
  return { name: access.name, ...(owner !== undefined ? { owner } : {}) };
}
