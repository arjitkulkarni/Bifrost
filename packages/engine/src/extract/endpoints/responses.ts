import type ts from 'typescript6';
import type { Shape, SourceLocation } from '@bifrost/shared';
import type { EndpointInfo } from '../../types';
import type { ExtractContext } from '../core/context';
import { DependencyCollector } from '../core/dependencies';
import type { ExpressionShapes } from '../core/expressionShapes';
import { sortedUnique } from '../core/order';
import { UNKNOWN, unionOf, unknownPaths } from '../core/shapeOps';
import type { Env } from '../core/values';
import { errorShape } from './errorBodies';
import { collectSends, handlerFunctions, type Send, type SendCollection } from './sends';

/** Turns the handlers of a route into the endpoint's response contract. */

export interface ResponseInfo {
  response: Shape;
  responseSource: EndpointInfo['responseSource'];
  responseLocation?: SourceLocation;
  responseDependsOn: string[];
  errorResponse?: Shape;
}

export interface ResponseRequest {
  /** "GET /api/users/:param", for messages. */
  label: string;
  handlers: readonly ts.Expression[];
  env?: Env;
  location: SourceLocation;
}

export function describeResponse(
  ctx: ExtractContext,
  shapes: ExpressionShapes,
  request: ResponseRequest,
): ResponseInfo {
  const collections: SendCollection[] = [];
  for (const handler of request.handlers) {
    for (const { fn, env } of handlerFunctions(ctx, handler, request.env)) {
      collections.push(collectSends(ctx, fn, env));
    }
  }
  // The last handler answers; middleware before it only adds what it can describe exactly.
  const main = collections.at(-1);
  return responseFromSends(ctx, shapes, request, main, collections.slice(0, -1));
}

export function responseFromSends(
  ctx: ExtractContext,
  shapes: ExpressionShapes,
  request: Pick<ResponseRequest, 'label' | 'location'>,
  main: SendCollection | undefined,
  middleware: readonly SendCollection[] = [],
): ResponseInfo {
  const success = successResponse(ctx, shapes, request, main, middleware);
  const errorResponse = errorShape(shapes, main ? [...middleware, main] : middleware);
  return errorResponse ? { ...success, errorResponse } : success;
}

function successResponse(
  ctx: ExtractContext,
  shapes: ExpressionShapes,
  request: Pick<ResponseRequest, 'label' | 'location'>,
  main: SendCollection | undefined,
  middleware: readonly SendCollection[],
): ResponseInfo {
  const files = new Set<string>([request.location.file]);
  const dependencies = new DependencyCollector(ctx, files);
  const unknown = (reason: string, at?: SourceLocation): ResponseInfo => {
    ctx.sink.add(
      'warning',
      'unknown_response_type',
      `The response of ${request.label} could not be determined: ${reason}.`,
      at ?? request.location,
    );
    return { response: UNKNOWN, responseSource: 'unknown', responseDependsOn: sortedUnique(files) };
  };
  if (!main) return unknown('its handler was not found in the repository');
  for (const fn of main.functions) dependencies.addNode(fn);

  const answers = main.sends.filter((s) => s.status !== 'error');
  const bodies = answers.filter((s) => s.kind === 'json' && s.body);
  const shape = (send: Send): Shape | undefined => {
    dependencies.addExpression(send.body!, send.env);
    return shapes.evaluate(send.body!, send.env, (file) => files.add(file));
  };
  const declared = (send: Send): ResponseInfo | undefined => {
    if (!main.declared) return undefined;
    dependencies.addType(main.declared);
    const body = shapes.ofType(main.declared, (file) => files.add(file));
    if (!body || unknownPaths(body).length > 0) return undefined;
    return {
      response: body,
      responseSource: 'declared',
      responseLocation: ctx.program.locate(send.node),
      responseDependsOn: sortedUnique(files),
    };
  };
  const known: Shape[] = [];
  for (const send of bodies) {
    const body = shape(send);
    if (body?.kind === 'unknown') {
      // Keep collecting: every branch contributes to what the response depends on.
      for (const other of bodies) dependencies.addExpression(other.body!, other.env);
      // The code's own type is preferred because annotations often include the error body.
      return (
        declared(send) ??
        unknown('the value it sends has no static type', ctx.program.locate(send.node))
      );
    }
    known.push(body ?? { kind: 'null' });
  }
  if (bodies.length === 0) {
    const empty = answers.find((s) => s.kind === 'empty');
    if (answers.some((s) => s.kind === 'other'))
      return unknown('it sends a redirect, file, stream or rendered page');
    if (main.escaped)
      return unknown('the response object is passed to code that could not be followed');
    if (!empty) return unknown('no successful res.json() or res.send() call was found');
    // `res.sendStatus(204)` is a real contract: there is no body to read from.
    return {
      response: { kind: 'null' },
      responseSource: 'inferred',
      responseLocation: ctx.program.locate(empty.node),
      responseDependsOn: sortedUnique(files),
    };
  }
  for (const { sends } of middleware) {
    for (const send of sends) {
      if (send.status !== 'success' || send.kind !== 'json' || !send.body) continue;
      const body = shape(send);
      if (body && body.kind !== 'unknown') known.push(body);
    }
  }
  const response = unionOf(known) ?? UNKNOWN;
  const responseLocation = ctx.program.locate(bodies[0]!.node);
  const gaps = unknownPaths(response);
  if (gaps.length > 0) {
    const annotated = declared(bodies[0]!);
    if (annotated) return annotated;
    ctx.sink.add(
      'info',
      'unknown_response_type',
      `${request.label} sends fields without a static type: ${gaps.join(', ')}.`,
      responseLocation,
    );
  }
  return {
    response,
    responseSource: 'inferred',
    responseLocation,
    responseDependsOn: sortedUnique(files),
  };
}
