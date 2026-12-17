import ts from 'typescript6';
import type { Shape } from '@bifrost/shared';
import type { FunctionNode } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { arrayOf } from '../core/shapeOps';
import type { ShapeBuilder } from '../core/shapes';
import type { Request } from './expand';
import type { ResponseFlow } from './flow';
import type { CallFrame, FlowState } from './flowState';

/** Follow the response of one request from the client call to its uses. */
export function followRequest(ctx: ExtractContext, flow: ResponseFlow, request: Request): void {
  const { client, frame, site } = request;
  const start: FlowState = {
    kind: 'value',
    wrap: [],
    path: [],
    arrays: 0,
    ...(frame ? { frame } : {}),
  };
  // `http.get<User, User>(url)` states what an interceptor makes of the response.
  const { typeArguments } = client.call;
  const generic = (client.inside && typeArguments?.[1]) ?? typeArguments?.[0];
  const declared = generic ? ctx.checker.getTypeFromTypeNode(generic) : undefined;
  if (client.result === 'response') flow.run(client.call, { ...start, kind: 'response' });
  else if (client.result === 'transformed') flow.escape(start);
  else if (client.inside) {
    const inner = client.inside.reduce<FlowState | undefined>(
      (state, name) => state && flow.member(state, textOf(name), name, false),
      start,
    );
    if (inner) flow.noteType(declared, inner);
    if (inner) flow.run(client.call, inner);
  } else {
    flow.noteType(declared, start);
    const isWrapped =
      client.result === 'axios' ||
      client.result === 'swr' ||
      (client.result === 'unknown' && isEnvelope(ctx, client.call));
    if (isWrapped) flow.run(client.call, { ...start, wrap: ['data'] });
    else flow.run(client.call, client.result === 'body' ? start : { ...start, kind: 'unknown' });
  }
  // The inside of a wrapper may be too indirect to follow (streams, adapters). Its signature
  // `request<T>(...): Promise<T>` still says that callers receive the body.
  const outermost = frame && outermostFrame(frame);
  if (!outermost || flow.reached(site) || !returnsItsTypeParameter(ctx, outermost.fn)) return;
  flow.run(site, { kind: 'value', wrap: outermost.wrap, path: [], arrays: 0 });
}

const textOf = (name: ts.Node): string =>
  ts.isIdentifier(name) || ts.isStringLiteralLike(name) ? name.text : name.getText();

function outermostFrame(frame: CallFrame): CallFrame {
  let current = frame;
  while (current.up) current = current.up;
  return current;
}

/** `request<T>(path): Promise<T>`, whether the result is annotated or inferred. */
function returnsItsTypeParameter(ctx: ExtractContext, fn: FunctionNode): boolean {
  if (!fn.typeParameters?.length) return false;
  const signature = ctx.checker.getSignatureFromDeclaration(fn as ts.SignatureDeclaration);
  const type =
    signature && ctx.checker.getAwaitedType(ctx.checker.getReturnTypeOfSignature(signature));
  // Awaiting a generic yields `Awaited<T>`, which still names the parameter.
  const parameter = type?.aliasSymbol?.name === 'Awaited' ? type.aliasTypeArguments?.[0] : type;
  return ((parameter?.flags ?? 0) & ts.TypeFlags.TypeParameter) !== 0;
}

/** Does a typed but unseen client return `{ data, status, … }` like axios does? */
function isEnvelope(ctx: ExtractContext, call: ts.CallExpression): boolean {
  const type = ctx.checker.getAwaitedType(ctx.checker.getTypeAtLocation(call));
  if (!type || !(type.flags & ts.TypeFlags.Object)) return false;
  return (
    !!type.getProperty('data') &&
    ['status', 'headers', 'statusText'].some((name) => !!type.getProperty(name))
  );
}

/** The type the code declares for the whole body. */
export function expectedOf(
  flow: ResponseFlow,
  shapes: ShapeBuilder,
): { expected: Shape; expectedTypeName?: string } | undefined {
  for (const root of flow.roots) {
    if (root.path.length > 0) continue;
    const shape = shapes.fromType(root.type);
    if (!shape || shape.kind === 'unknown') continue;
    const name = shapes.declaredName(root.type) ?? elementName(shape);
    return { expected: arrayOf(shape, root.arrays), ...(name ? { expectedTypeName: name } : {}) };
  }
  return undefined;
}

/** `User[]` is named after its element. */
const elementName = (shape: Shape): string | undefined =>
  shape.kind === 'array' && shape.element
    ? (shape.element.typeName ?? elementName(shape.element))
    : undefined;
