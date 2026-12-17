import type { Shape } from '@bifrost/shared';
import { memberAccess, unwrap } from '../core/ast';
import { guarded, type ExtractContext } from '../core/context';
import type { ExpressionShapes } from '../core/expressionShapes';
import { unionOf } from '../core/shapeOps';
import { collectErrorSends, type SendCollection } from './sends';

/**
 * What the repository sends with failed requests. That is not part of an endpoint's contract, but
 * it explains a consumer that reads `body.message` although no successful response has it.
 */

/**
 * Bodies of a handler's own error answers, as in `res.status(404).json({ error })`. Bodies that
 * cannot be determined stay in the result, so that it never looks complete without them.
 */
export function errorShape(
  shapes: ExpressionShapes,
  collections: readonly SendCollection[],
): Shape | undefined {
  const bodies = collections
    .flatMap((c) => c.sends)
    .filter((s) => s.status === 'error' && s.kind === 'json' && s.body)
    .map((s) => shapes.evaluate(s.body!, s.env) ?? ({ kind: 'unknown' } as const));
  return joinErrors(bodies);
}

/**
 * One shape for several error bodies. The known ones stay readable next to one that could not be
 * determined, which a plain union would give up.
 */
export function joinErrors(bodies: ReadonlyArray<Shape | undefined>): Shape | undefined {
  const all = bodies.flatMap((b) => (b?.kind === 'union' ? (b.options ?? []) : (b ?? [])));
  const gap = all.find((b) => b.kind === 'unknown');
  const known = unionOf(all.filter((b) => b.kind !== 'unknown'));
  return known && gap ? { kind: 'union', options: [known, gap] } : (known ?? gap);
}

/** Bodies sent by Express error middleware: `app.use((err, req, res, next) => …)`. */
export function middlewareErrorShape(
  ctx: ExtractContext,
  shapes: ExpressionShapes,
): Shape | undefined {
  const collections: SendCollection[] = [];
  for (const call of ctx.index.calls) {
    if (memberAccess(unwrap(call.expression))?.name !== 'use') continue;
    for (const argument of call.arguments) {
      for (const { fn, env } of ctx.values.functionsOf(argument)) {
        if (fn.parameters.length === 4) collections.push(collectErrorSends(ctx, fn, env));
      }
    }
  }
  return guarded(
    () => errorShape(shapes, collections),
    () => undefined,
  );
}
