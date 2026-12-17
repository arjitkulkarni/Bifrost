import ts from 'typescript6';
import { memberAccess, unwrap } from '../core/ast';
import { calleeNames } from './callNames';
import type { ResponseFlow } from './flow';
import type { FlowState } from './flowState';

/**
 * `this.http.get('/api/users').pipe(map((body) => body.users), tap(log))`: each operator gets what
 * the one before it made of the response (RxJS, as Angular services use it).
 */

/** The value goes on as it is; a callback, if there is one, sees it. */
const SAME_VALUE =
  /^(?:tap|filter|first|last|take|takeUntil|takeUntilDestroyed|takeWhile|skip|catchError|finalize|retry|retryWhen|share|shareReplay|debounceTime|throttleTime|auditTime|delay|timeout|distinctUntilChanged|distinctUntilKeyChanged|observeOn|subscribeOn|startWith|endWith|defaultIfEmpty|throwIfEmpty)$/;
const SEES_VALUE = /^(?:tap|filter|first|last|takeWhile|distinctUntilChanged)$/;
/** What the callback returns goes on instead. */
const NEW_VALUE = /^(?:map|switchMap|mergeMap|concatMap|exhaustMap|flatMap)$/;

export class ObservableFlow {
  constructor(private readonly flow: ResponseFlow) {}

  /** The value enters operator number `index` of a `pipe(...)` call. */
  enter(pipe: ts.CallExpression, index: number, state: FlowState): void {
    const argument = pipe.arguments[index];
    if (!argument) return this.flow.enqueue(pipe, state);
    const operator = unwrap(argument);
    if (!ts.isCallExpression(operator)) return this.flow.escape(state);
    const { name } = calleeNames(operator);
    const callback = operator.arguments[0];
    const isNew = NEW_VALUE.test(name);
    if (callback && (isNew || SEES_VALUE.test(name)))
      this.flow.calls.callback(operator, callback, [0], state);
    if (SAME_VALUE.test(name)) this.enter(pipe, index + 1, state);
    else if (!isNew) this.flow.escape(state);
  }

  /** The value is the result of the callback of `operator`. Returns false outside of a pipe. */
  resultOf(operator: ts.CallExpression, state: FlowState): boolean {
    const pipe = operator.parent;
    if (!ts.isCallExpression(pipe) || memberAccess(unwrap(pipe.expression))?.name !== 'pipe')
      return false;
    const index = pipe.arguments.indexOf(operator);
    if (index < 0) return false;
    if (NEW_VALUE.test(calleeNames(operator).name)) this.enter(pipe, index + 1, state);
    return true;
  }
}
