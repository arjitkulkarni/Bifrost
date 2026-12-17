/**
 * A minimal standard library for the type checker, embedded as a string.
 *
 * Why not the real lib.*.d.ts files: the engine is bundled into a serverless function, so nothing
 * may be read from disk, and the full DOM + ES libraries cost far more to bind and check than a
 * typical repository. Only what influences response shapes and field reads is declared here; a
 * missing global simply has type `any`, which the extractor reports as unknown instead of guessing.
 */

const CORE = `
interface Boolean { valueOf(): boolean }
interface Function { apply(thisArg: any, args?: any): any; call(thisArg: any, ...args: any[]): any; bind(thisArg: any, ...args: any[]): any; readonly length: number; readonly name: string; prototype: any }
interface CallableFunction extends Function {
  apply<T, A extends any[], R>(this: (this: T, ...args: A) => R, thisArg: T, args?: A): R;
  call<T, A extends any[], R>(this: (this: T, ...args: A) => R, thisArg: T, ...args: A): R;
  bind<T>(this: T, thisArg: any): T;
  bind(thisArg: any, ...args: any[]): any;
}
interface NewableFunction extends Function {}
interface IArguments { [index: number]: any; length: number; callee: Function }
interface Object { constructor: Function; toString(): string; toLocaleString(): string; valueOf(): Object; hasOwnProperty(v: PropertyKey): boolean }
interface ObjectConstructor {
  new(value?: any): any; (value?: any): any;
  keys(o: {}): string[];
  values<T>(o: { [s: string]: T } | ArrayLike<T>): T[]; values(o: {}): any[];
  entries<T>(o: { [s: string]: T } | ArrayLike<T>): [string, T][]; entries(o: {}): [string, any][];
  fromEntries<T = any>(entries: Iterable<readonly [PropertyKey, T]>): { [k: string]: T };
  assign<T extends {}, U>(target: T, source: U): T & U;
  assign<T extends {}, U, V>(target: T, a: U, b: V): T & U & V;
  assign(target: object, ...sources: any[]): any;
  freeze<T>(o: T): Readonly<T>; seal<T>(o: T): T; create(o: object | null, p?: any): any;
  getPrototypeOf(o: any): any; defineProperty<T>(o: T, p: PropertyKey, d: any): T;
  hasOwn(o: object, v: PropertyKey): boolean; is(a: any, b: any): boolean;
  getOwnPropertyNames(o: any): string[]; groupBy(items: any, fn: any): any;
}
declare var Object: ObjectConstructor;
interface FunctionConstructor { new(...args: string[]): Function; (...args: string[]): Function }
declare var Function: FunctionConstructor;
type PropertyKey = string | number | symbol;
interface Symbol { toString(): string; readonly description: string | undefined }
interface SymbolConstructor { (description?: string | number): symbol; for(key: string): symbol; readonly iterator: unique symbol; readonly asyncIterator: unique symbol; readonly hasInstance: unique symbol; readonly toPrimitive: unique symbol; readonly toStringTag: unique symbol; readonly dispose: unique symbol; readonly asyncDispose: unique symbol }
declare var Symbol: SymbolConstructor;
interface TemplateStringsArray extends ReadonlyArray<string> { readonly raw: readonly string[] }
interface ImportMeta { env: any; url: string; dirname: string; filename: string }
interface ImportAttributes { [key: string]: string }
interface ImportCallOptions { with?: ImportAttributes }

interface String {
  readonly length: number; readonly [index: number]: string;
  toString(): string; valueOf(): string; charAt(i: number): string; charCodeAt(i: number): number; codePointAt(i: number): number | undefined;
  concat(...s: string[]): string; indexOf(s: string, p?: number): number; lastIndexOf(s: string, p?: number): number; includes(s: string, p?: number): boolean;
  startsWith(s: string, p?: number): boolean; endsWith(s: string, p?: number): boolean; localeCompare(s: string, l?: any, o?: any): number;
  match(r: any): RegExpMatchArray | null; matchAll(r: any): IterableIterator<RegExpMatchArray>; replace(a: any, b: any): string; replaceAll(a: any, b: any): string; search(r: any): number;
  slice(a?: number, b?: number): string; split(s: any, limit?: number): string[]; substring(a: number, b?: number): string; substr(a: number, b?: number): string;
  toLowerCase(): string; toUpperCase(): string; toLocaleLowerCase(l?: any): string; toLocaleUpperCase(l?: any): string;
  trim(): string; trimStart(): string; trimEnd(): string; padStart(n: number, s?: string): string; padEnd(n: number, s?: string): string;
  repeat(n: number): string; normalize(f?: string): string; at(i: number): string | undefined;
  [Symbol.iterator](): IterableIterator<string>;
}
interface StringConstructor { new(value?: any): String; (value?: any): string; fromCharCode(...c: number[]): string; raw(t: any, ...s: any[]): string }
declare var String: StringConstructor;
interface Number { toString(radix?: number): string; toFixed(d?: number): string; toPrecision(p?: number): string; toExponential(d?: number): string; valueOf(): number; toLocaleString(l?: any, o?: any): string }
interface NumberConstructor { new(value?: any): Number; (value?: any): number; isInteger(v: unknown): boolean; isFinite(v: unknown): boolean; isNaN(v: unknown): boolean; isSafeInteger(v: unknown): boolean; parseFloat(s: string): number; parseInt(s: string, r?: number): number; readonly MAX_SAFE_INTEGER: number; readonly MIN_SAFE_INTEGER: number; readonly MAX_VALUE: number; readonly MIN_VALUE: number; readonly EPSILON: number; readonly POSITIVE_INFINITY: number; readonly NEGATIVE_INFINITY: number; readonly NaN: number }
declare var Number: NumberConstructor;
interface BooleanConstructor { new(value?: any): Boolean; <T>(value?: T): boolean }
declare var Boolean: BooleanConstructor;
interface BigInt { toString(radix?: number): string }
interface BigIntConstructor { (v: any): bigint }
declare var BigInt: BigIntConstructor;
interface Math { [k: string]: any; readonly PI: number; abs(n: number): number; ceil(n: number): number; floor(n: number): number; round(n: number): number; trunc(n: number): number; max(...n: number[]): number; min(...n: number[]): number; pow(a: number, b: number): number; random(): number; sqrt(n: number): number; sign(n: number): number; log(n: number): number; log2(n: number): number; log10(n: number): number; exp(n: number): number; hypot(...n: number[]): number }
declare var Math: Math;
interface JSON { parse(text: string, reviver?: any): any; stringify(value: any, replacer?: any, space?: any): string }
declare var JSON: JSON;
interface RegExpMatchArray extends Array<string> { index?: number; input?: string; 0: string; groups?: { [key: string]: string } }
interface RegExpExecArray extends RegExpMatchArray {}
interface RegExp { exec(s: string): RegExpExecArray | null; test(s: string): boolean; readonly source: string; readonly flags: string; lastIndex: number }
interface RegExpConstructor { new(p: any, f?: string): RegExp; (p: any, f?: string): RegExp }
declare var RegExp: RegExpConstructor;
interface Error { name: string; message: string; stack?: string; cause?: unknown }
interface ErrorConstructor { new(message?: string, options?: any): Error; (message?: string, options?: any): Error; captureStackTrace(target: object, fn?: any): void }
declare var Error: ErrorConstructor;
declare var TypeError: ErrorConstructor; declare var RangeError: ErrorConstructor; declare var SyntaxError: ErrorConstructor; declare var AggregateError: any;
interface Date {
  toString(): string; toISOString(): string; toJSON(key?: any): string; toDateString(): string; toTimeString(): string; toUTCString(): string;
  toLocaleString(l?: any, o?: any): string; toLocaleDateString(l?: any, o?: any): string; toLocaleTimeString(l?: any, o?: any): string;
  getTime(): number; valueOf(): number; getFullYear(): number; getMonth(): number; getDate(): number; getDay(): number; getHours(): number; getMinutes(): number; getSeconds(): number; getMilliseconds(): number; getTimezoneOffset(): number;
  getUTCFullYear(): number; getUTCMonth(): number; getUTCDate(): number; getUTCDay(): number; getUTCHours(): number; getUTCMinutes(): number; getUTCSeconds(): number;
  setTime(n: number): number; setFullYear(...n: number[]): number; setMonth(...n: number[]): number; setDate(n: number): number; setHours(...n: number[]): number; setMinutes(...n: number[]): number; setSeconds(...n: number[]): number; setMilliseconds(n: number): number;
  setUTCFullYear(...n: number[]): number; setUTCMonth(...n: number[]): number; setUTCDate(n: number): number; setUTCHours(...n: number[]): number; setUTCMinutes(...n: number[]): number; setUTCSeconds(...n: number[]): number;
}
interface DateConstructor { new(...args: any[]): Date; (): string; now(): number; parse(s: string): number; UTC(...n: number[]): number }
declare var Date: DateConstructor;
`;

const UTILITY_TYPES = `
type Partial<T> = { [P in keyof T]?: T[P] };
type Required<T> = { [P in keyof T]-?: T[P] };
type Readonly<T> = { readonly [P in keyof T]: T[P] };
type Pick<T, K extends keyof T> = { [P in K]: T[P] };
type Record<K extends keyof any, T> = { [P in K]: T };
type Exclude<T, U> = T extends U ? never : T;
type Extract<T, U> = T extends U ? T : never;
type Omit<T, K extends keyof any> = Pick<T, Exclude<keyof T, K>>;
type NonNullable<T> = T & {};
type Parameters<T extends (...args: any) => any> = T extends (...args: infer P) => any ? P : never;
type ConstructorParameters<T extends abstract new (...args: any) => any> = T extends abstract new (...args: infer P) => any ? P : never;
type ReturnType<T extends (...args: any) => any> = T extends (...args: any) => infer R ? R : any;
type InstanceType<T extends abstract new (...args: any) => any> = T extends abstract new (...args: any) => infer R ? R : any;
type Uppercase<S extends string> = intrinsic; type Lowercase<S extends string> = intrinsic;
type Capitalize<S extends string> = intrinsic; type Uncapitalize<S extends string> = intrinsic;
type NoInfer<T> = intrinsic;
interface ThisType<T> {}
type Awaited<T> = T extends null | undefined ? T : T extends object & { then(onfulfilled: infer F, ...args: infer _): any } ? F extends (value: infer V, ...args: infer _) => any ? Awaited<V> : never : T;
`;

const COLLECTIONS = `
interface IteratorYieldResult<T> { done?: false; value: T }
interface IteratorReturnResult<R> { done: true; value: R }
type IteratorResult<T, R = any> = IteratorYieldResult<T> | IteratorReturnResult<R>;
interface Iterator<T, R = any, N = any> { next(...args: [] | [N]): IteratorResult<T, R>; return?(value?: R): IteratorResult<T, R>; throw?(e?: any): IteratorResult<T, R> }
interface Iterable<T, R = any, N = any> { [Symbol.iterator](): Iterator<T, R, N> }
interface IterableIterator<T, R = any, N = any> extends Iterator<T, R, N> { [Symbol.iterator](): IterableIterator<T, R, N> }
interface IteratorObject<T, R = unknown, N = unknown> extends Iterator<T, R, N> { [Symbol.iterator](): IteratorObject<T, R, N> }
interface Generator<T = unknown, R = any, N = any> extends IteratorObject<T, R, N> { next(...args: [] | [N]): IteratorResult<T, R>; return(value: R): IteratorResult<T, R>; throw(e: any): IteratorResult<T, R>; [Symbol.iterator](): Generator<T, R, N> }
interface AsyncIterator<T, R = any, N = any> { next(...args: [] | [N]): Promise<IteratorResult<T, R>>; return?(value?: R | PromiseLike<R>): Promise<IteratorResult<T, R>>; throw?(e?: any): Promise<IteratorResult<T, R>> }
interface AsyncIterable<T, R = any, N = any> { [Symbol.asyncIterator](): AsyncIterator<T, R, N> }
interface AsyncIterableIterator<T, R = any, N = any> extends AsyncIterator<T, R, N> { [Symbol.asyncIterator](): AsyncIterableIterator<T, R, N> }
interface AsyncGenerator<T = unknown, R = any, N = any> extends AsyncIterator<T, R, N> { [Symbol.asyncIterator](): AsyncGenerator<T, R, N> }
interface ArrayLike<T> { readonly length: number; readonly [n: number]: T }
interface ConcatArray<T> { readonly length: number; readonly [n: number]: T; join(s?: string): string; slice(a?: number, b?: number): T[] }
interface ReadonlyArray<T> {
  readonly length: number; readonly [n: number]: T; toString(): string;
  concat(...items: (T | ConcatArray<T>)[]): T[]; join(s?: string): string; slice(a?: number, b?: number): T[]; indexOf(v: T, i?: number): number; lastIndexOf(v: T, i?: number): number; includes(v: T, i?: number): boolean; at(i: number): T | undefined;
  every(p: (value: T, index: number, array: readonly T[]) => unknown, t?: any): boolean; some(p: (value: T, index: number, array: readonly T[]) => unknown, t?: any): boolean;
  forEach(f: (value: T, index: number, array: readonly T[]) => void, t?: any): void;
  map<U>(f: (value: T, index: number, array: readonly T[]) => U, t?: any): U[];
  filter<S extends T>(p: (value: T, index: number, array: readonly T[]) => value is S, t?: any): S[]; filter(p: (value: T, index: number, array: readonly T[]) => unknown, t?: any): T[];
  reduce(f: (acc: T, value: T, index: number, array: readonly T[]) => T): T; reduce(f: (acc: T, value: T, index: number, array: readonly T[]) => T, init: T): T; reduce<U>(f: (acc: U, value: T, index: number, array: readonly T[]) => U, init: U): U;
  reduceRight<U>(f: (acc: U, value: T, index: number, array: readonly T[]) => U, init: U): U;
  find<S extends T>(p: (value: T, index: number, obj: readonly T[]) => value is S, t?: any): S | undefined; find(p: (value: T, index: number, obj: readonly T[]) => unknown, t?: any): T | undefined;
  findIndex(p: (value: T, index: number, obj: readonly T[]) => unknown, t?: any): number; findLast(p: (value: T, index: number, obj: readonly T[]) => unknown, t?: any): T | undefined; findLastIndex(p: (value: T, index: number, obj: readonly T[]) => unknown, t?: any): number;
  flatMap<U>(f: (value: T, index: number, array: readonly T[]) => U | readonly U[], t?: any): U[]; flat<A, D extends number = 1>(this: A, depth?: D): any[];
  toSorted(c?: (a: T, b: T) => number): T[]; toReversed(): T[]; toSpliced(a: number, b?: number, ...i: T[]): T[]; with(i: number, v: T): T[];
  entries(): IterableIterator<[number, T]>; keys(): IterableIterator<number>; values(): IterableIterator<T>; [Symbol.iterator](): IterableIterator<T>;
}
interface Array<T> {
  length: number; [n: number]: T; toString(): string;
  push(...items: T[]): number; pop(): T | undefined; shift(): T | undefined; unshift(...items: T[]): number; reverse(): T[]; sort(c?: (a: T, b: T) => number): this; splice(a: number, b?: number, ...i: T[]): T[]; fill(v: T, a?: number, b?: number): this;
  concat(...items: (T | ConcatArray<T>)[]): T[]; join(s?: string): string; slice(a?: number, b?: number): T[]; indexOf(v: T, i?: number): number; lastIndexOf(v: T, i?: number): number; includes(v: T, i?: number): boolean; at(i: number): T | undefined;
  every(p: (value: T, index: number, array: T[]) => unknown, t?: any): boolean; some(p: (value: T, index: number, array: T[]) => unknown, t?: any): boolean;
  forEach(f: (value: T, index: number, array: T[]) => void, t?: any): void;
  map<U>(f: (value: T, index: number, array: T[]) => U, t?: any): U[];
  filter<S extends T>(p: (value: T, index: number, array: T[]) => value is S, t?: any): S[]; filter(p: (value: T, index: number, array: T[]) => unknown, t?: any): T[];
  reduce(f: (acc: T, value: T, index: number, array: T[]) => T): T; reduce(f: (acc: T, value: T, index: number, array: T[]) => T, init: T): T; reduce<U>(f: (acc: U, value: T, index: number, array: T[]) => U, init: U): U;
  reduceRight<U>(f: (acc: U, value: T, index: number, array: T[]) => U, init: U): U;
  find<S extends T>(p: (value: T, index: number, obj: T[]) => value is S, t?: any): S | undefined; find(p: (value: T, index: number, obj: T[]) => unknown, t?: any): T | undefined;
  findIndex(p: (value: T, index: number, obj: T[]) => unknown, t?: any): number; findLast(p: (value: T, index: number, obj: T[]) => unknown, t?: any): T | undefined; findLastIndex(p: (value: T, index: number, obj: T[]) => unknown, t?: any): number;
  flatMap<U>(f: (value: T, index: number, array: T[]) => U | readonly U[], t?: any): U[]; flat<U>(this: U[][]): U[]; flat(depth?: number): any[];
  toSorted(c?: (a: T, b: T) => number): T[]; toReversed(): T[]; toSpliced(a: number, b?: number, ...i: T[]): T[]; with(i: number, v: T): T[];
  entries(): IterableIterator<[number, T]>; keys(): IterableIterator<number>; values(): IterableIterator<T>; [Symbol.iterator](): IterableIterator<T>;
}
interface ArrayConstructor { new(length?: number): any[]; new<T = any>(...items: T[]): T[]; (length?: number): any[]; <T = any>(...items: T[]): T[]; isArray(v: any): v is any[]; of<T>(...items: T[]): T[]; from<T>(i: Iterable<T> | ArrayLike<T>): T[]; from<T, U>(i: Iterable<T> | ArrayLike<T>, f: (v: T, k: number) => U): U[] }
declare var Array: ArrayConstructor;
interface Map<K, V> { readonly size: number; get(k: K): V | undefined; set(k: K, v: V): this; has(k: K): boolean; delete(k: K): boolean; clear(): void; forEach(f: (v: V, k: K, m: Map<K, V>) => void): void; entries(): IterableIterator<[K, V]>; keys(): IterableIterator<K>; values(): IterableIterator<V>; [Symbol.iterator](): IterableIterator<[K, V]> }
interface MapConstructor { new<K = any, V = any>(i?: Iterable<readonly [K, V]> | null): Map<K, V>; groupBy<K, T>(items: Iterable<T>, f: (v: T, i: number) => K): Map<K, T[]> }
declare var Map: MapConstructor;
interface ReadonlyMap<K, V> { readonly size: number; get(k: K): V | undefined; has(k: K): boolean; forEach(f: (v: V, k: K) => void): void; entries(): IterableIterator<[K, V]>; keys(): IterableIterator<K>; values(): IterableIterator<V>; [Symbol.iterator](): IterableIterator<[K, V]> }
interface Set<T> { readonly size: number; add(v: T): this; has(v: T): boolean; delete(v: T): boolean; clear(): void; forEach(f: (v: T) => void): void; entries(): IterableIterator<[T, T]>; keys(): IterableIterator<T>; values(): IterableIterator<T>; [Symbol.iterator](): IterableIterator<T> }
interface SetConstructor { new<T = any>(i?: Iterable<T> | null): Set<T> }
declare var Set: SetConstructor;
interface ReadonlySet<T> { readonly size: number; has(v: T): boolean; forEach(f: (v: T) => void): void; values(): IterableIterator<T>; [Symbol.iterator](): IterableIterator<T> }
interface WeakMap<K, V> { get(k: K): V | undefined; set(k: K, v: V): this; has(k: K): boolean; delete(k: K): boolean }
declare var WeakMap: { new<K = any, V = any>(): WeakMap<K, V> };
interface WeakSet<T> { add(v: T): this; has(v: T): boolean; delete(v: T): boolean }
declare var WeakSet: { new<T = any>(): WeakSet<T> };
`;

const ASYNC_AND_PLATFORM = `
interface PromiseLike<T> { then<A = T, B = never>(ok?: ((value: T) => A | PromiseLike<A>) | null, bad?: ((reason: any) => B | PromiseLike<B>) | null): PromiseLike<A | B> }
interface Promise<T> {
  then<A = T, B = never>(ok?: ((value: T) => A | PromiseLike<A>) | null, bad?: ((reason: any) => B | PromiseLike<B>) | null): Promise<A | B>;
  catch<B = never>(bad?: ((reason: any) => B | PromiseLike<B>) | null): Promise<T | B>;
  finally(f?: (() => void) | null): Promise<T>;
}
interface PromiseFulfilledResult<T> { status: 'fulfilled'; value: T }
interface PromiseRejectedResult { status: 'rejected'; reason: any }
type PromiseSettledResult<T> = PromiseFulfilledResult<T> | PromiseRejectedResult;
interface PromiseConstructor {
  new<T>(f: (ok: (value: T | PromiseLike<T>) => void, bad: (reason?: any) => void) => void): Promise<T>;
  all<T extends readonly unknown[] | []>(v: T): Promise<{ -readonly [P in keyof T]: Awaited<T[P]> }>; all<T>(v: Iterable<T | PromiseLike<T>>): Promise<Awaited<T>[]>;
  allSettled<T extends readonly unknown[] | []>(v: T): Promise<{ -readonly [P in keyof T]: PromiseSettledResult<Awaited<T[P]>> }>;
  race<T extends readonly unknown[] | []>(v: T): Promise<Awaited<T[number]>>; any<T extends readonly unknown[] | []>(v: T): Promise<Awaited<T[number]>>;
  resolve(): Promise<void>; resolve<T>(v: T): Promise<Awaited<T>>; reject<T = never>(r?: any): Promise<T>;
}
declare var Promise: PromiseConstructor;
interface Headers { get(n: string): string | null; set(n: string, v: string): void; has(n: string): boolean; append(n: string, v: string): void; delete(n: string): void; forEach(f: (v: string, k: string) => void): void }
declare var Headers: { new(i?: any): Headers };
interface AbortSignal { readonly aborted: boolean; readonly reason: any; addEventListener(t: string, f: any): void }
interface AbortController { readonly signal: AbortSignal; abort(r?: any): void }
declare var AbortController: { new(): AbortController };
interface RequestInit { method?: string; headers?: any; body?: any; signal?: AbortSignal | null; credentials?: string; mode?: string; cache?: string; redirect?: string; next?: any }
interface Request { readonly url: string; readonly method: string; readonly headers: Headers; json(): Promise<any>; text(): Promise<string>; formData(): Promise<any> }
declare var Request: { new(u: any, i?: RequestInit): Request };
interface Response { readonly ok: boolean; readonly status: number; readonly statusText: string; readonly url: string; readonly headers: Headers; readonly body: any; readonly redirected: boolean; json(): Promise<any>; text(): Promise<string>; blob(): Promise<any>; arrayBuffer(): Promise<any>; formData(): Promise<any>; clone(): Response }
interface ResponseInit { status?: number; statusText?: string; headers?: any }
declare var Response: { new(b?: any, i?: ResponseInit): Response; json(data: any, init?: ResponseInit): Response; error(): Response; redirect(u: string, s?: number): Response };
declare function fetch(input: any, init?: RequestInit): Promise<Response>;
interface URLSearchParams { get(n: string): string | null; getAll(n: string): string[]; set(n: string, v: string): void; append(n: string, v: string): void; has(n: string): boolean; delete(n: string): void; toString(): string; readonly size: number; forEach(f: (v: string, k: string) => void): void; [Symbol.iterator](): IterableIterator<[string, string]> }
declare var URLSearchParams: { new(i?: any): URLSearchParams };
interface URL { href: string; origin: string; protocol: string; host: string; hostname: string; port: string; pathname: string; search: string; hash: string; readonly searchParams: URLSearchParams; toString(): string }
declare var URL: { new(u: any, b?: any): URL; createObjectURL(o: any): string; revokeObjectURL(u: string): void };
declare var console: { log(...a: any[]): void; info(...a: any[]): void; warn(...a: any[]): void; error(...a: any[]): void; debug(...a: any[]): void; table(...a: any[]): void };
declare var process: { env: { [key: string]: string | undefined }; argv: string[]; exit(code?: number): never; cwd(): string; on(e: string, f: any): any; uptime(): number; pid: number; version: string; platform: string; memoryUsage(): any; nextTick(f: any, ...a: any[]): void; exitCode: any; hrtime: any };
declare function setTimeout(f: any, ms?: number, ...a: any[]): any; declare function clearTimeout(t: any): void;
declare function setInterval(f: any, ms?: number, ...a: any[]): any; declare function clearInterval(t: any): void;
declare function queueMicrotask(f: () => void): void; declare function structuredClone<T>(v: T, o?: any): T;
declare function encodeURIComponent(v: any): string; declare function decodeURIComponent(v: string): string; declare function encodeURI(v: string): string; declare function decodeURI(v: string): string;
declare function parseInt(s: string, r?: number): number; declare function parseFloat(s: string): number; declare function isNaN(n: number): boolean; declare function isFinite(n: number): boolean;
declare var NaN: number; declare var Infinity: number;
`;

export const MINIMAL_LIB = [CORE, UTILITY_TYPES, COLLECTIONS, ASYNC_AND_PLATFORM].join('\n');
