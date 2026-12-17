import ts from 'typescript6';
import type { HttpMethod } from '@bifrost/shared';
import type { EndpointInfo } from '../../types';
import { normalizeRoutePath } from '../../util/paths';
import {
  enclosingFunction,
  isFunctionNode,
  memberAccess,
  unwrap,
  walk,
  type FunctionNode,
} from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { ExpressionShapes } from '../core/expressionShapes';
import { externalMember } from '../core/values';
import { describeResponse, responseFromSends } from './responses';
import { statusOf } from './status';
import type { Send, SendCollection } from './sends';

/** Next.js endpoints: `app/**\/route.ts` handlers and `pages/api/**` functions. */

const APP_ROUTE = /^app\/(?:(.*)\/)?route\.[jt]sx?$/;
const PAGES_ROUTE = /^(?:.*\/)?pages\/(api(?:\/.*)?)\.[jt]sx?$/;
const METHODS: readonly HttpMethod[] = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'];

export function collectNextEndpoints(
  ctx: ExtractContext,
  shapes: ExpressionShapes,
): EndpointInfo[] {
  const out: EndpointInfo[] = [];
  for (const { file, source } of ctx.production) {
    const directory = APP_ROUTE.exec(firstAppSegment(file));
    const page = PAGES_ROUTE.exec(file);
    if (!directory && !page) continue;
    const rawPath = directory
      ? `/${directory[1] ?? ''}`
      : `/${page![1]!.replace(/(?:^|\/)index$/, '')}`;
    const path = nextPath(rawPath);
    const module = ctx.program.moduleOf(source);
    if (!module) continue;
    const add = (
      method: HttpMethod,
      node: ts.Node,
      response: ReturnType<typeof describeResponse>,
    ) => {
      const componentKey = ctx.componentOf(file);
      out.push({
        repoKey: ctx.repoKey,
        ...(componentKey ? { componentKey } : {}),
        method,
        path,
        rawPath,
        handlerFile: file,
        location: ctx.program.locate(node),
        ...response,
      });
    };
    if (directory) {
      for (const method of METHODS) {
        const handler = ctx.values
          .member({ node: source }, method)
          .find((v) => isFunctionNode(v.node));
        if (!handler) continue;
        const fn = handler.node as FunctionNode;
        const request = { label: `${method} ${path}`, location: ctx.program.locate(fn) };
        add(method, fn, responseFromSends(ctx, shapes, request, returnedResponses(ctx, fn)));
      }
    } else {
      const handler = ctx.values
        .member({ node: source }, 'default')
        .find((v) => isFunctionNode(v.node));
      if (!handler) continue;
      const fn = handler.node as ts.FunctionExpression;
      const request = { label: `ALL ${path}`, location: ctx.program.locate(fn), handlers: [fn] };
      add('ALL', fn, describeResponse(ctx, shapes, request));
    }
  }
  return out;
}

/** `apps/web/src/app/api/users/route.ts` → `app/api/users/route.ts`, keeping the outermost app directory. */
function firstAppSegment(file: string): string {
  const segments = file.split('/');
  const index = segments.indexOf('app');
  return index < 0 ? file : segments.slice(index).join('/');
}

/** Route groups `(admin)` and slots `@modal` are not part of the URL; `[...slug]` matches any depth. */
function nextPath(rawPath: string): string {
  const segments = rawPath.split('/').filter((s) => !/^\(.*\)$/.test(s) && !s.startsWith('@'));
  return normalizeRoutePath(segments.map((s) => (/^\[?\[\.\.\./.test(s) ? '*' : s)).join('/'));
}

/** `return NextResponse.json(body, { status })` and `return Response.json(body)`. */
function returnedResponses(ctx: ExtractContext, fn: FunctionNode): SendCollection {
  const sends: Send[] = [];
  walk(fn, (node) => {
    if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) return;
    const body = node.arguments?.[0];
    const init = node.arguments?.[1];
    if (ts.isCallExpression(node)) {
      const access = memberAccess(unwrap(node.expression));
      if (!access || access.name !== 'json' || !isResponseClass(ctx, access.target)) return;
      const status = statusFromInit(ctx, init);
      sends.push({ kind: 'json', status, node, ...(body ? { body } : {}) });
    } else if (isResponseClass(ctx, node.expression)) {
      const isEmpty = !body || unwrap(body).kind === ts.SyntaxKind.NullKeyword;
      sends.push({ kind: isEmpty ? 'empty' : 'other', status: statusFromInit(ctx, init), node });
    }
  });
  return {
    sends: sends.filter((s) => enclosingFunction(s.node) !== undefined),
    functions: new Set([fn]),
    escaped: false,
  };
}

function isResponseClass(ctx: ExtractContext, expr: ts.Expression): boolean {
  const node = unwrap(expr);
  const external = ctx.values.externalOf(node);
  if (external)
    return external.module === 'next/server' && externalMember(external) === 'NextResponse';
  return ts.isIdentifier(node) && node.text === 'Response';
}

function statusFromInit(ctx: ExtractContext, init: ts.Expression | undefined): Send['status'] {
  for (const value of init ? ctx.values.resolve(init) : []) {
    for (const status of ctx.values.member(value, 'status')) {
      if (!status.absent && ts.isExpression(status.node))
        return statusOf(ctx, status.node, status.env);
    }
  }
  return 'success';
}
