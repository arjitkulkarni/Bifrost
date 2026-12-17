import ts from 'typescript6';
import { isFunctionNode, memberAccess, unwrap } from '../core/ast';
import type { ExtractContext } from '../core/context';
import { Env, type Bindable } from '../core/values';

/**
 * Many services keep their routers in a table: `routes.forEach((r) => app.use(r.path, r.router))`.
 * Each entry is analysed on its own; evaluating `r.path` and `r.router` independently would pair
 * every path with every router.
 */

const MAX_ENTRIES = 500;

export function loopEnvironments(ctx: ExtractContext, node: ts.Node): Array<Env | undefined> {
  let current: ts.Node = node;
  for (
    let parent = node.parent as ts.Node | undefined;
    parent;
    parent = parent.parent as ts.Node | undefined
  ) {
    if (ts.isForOfStatement(parent) && ts.isVariableDeclarationList(parent.initializer)) {
      const variable = parent.initializer.declarations[0];
      const entries =
        variable && current === parent.statement ? entriesOf(ctx, parent.expression) : [];
      if (variable && entries.length > 0)
        return entries.map((e) => bindEntry(variable, e.expr, e.env));
    }
    if (isFunctionNode(parent)) {
      const call = parent.parent;
      const access = ts.isCallExpression(call) ? memberAccess(unwrap(call.expression)) : undefined;
      if (!access || (access.name !== 'forEach' && access.name !== 'map')) return [undefined];
      const entries = entriesOf(ctx, access.target);
      const param = parent.parameters[0];
      if (!param || entries.length === 0) return [undefined];
      return entries.map((e) => bindEntry(param, e.expr, e.env));
    }
    current = parent;
  }
  return [undefined];
}

const bindEntry = (target: Bindable, expr: ts.Expression, env?: Env): Env =>
  new Env(new Map([[target, { expr, ...(env ? { env } : {}) }]]));

function entriesOf(
  ctx: ExtractContext,
  list: ts.Expression,
): Array<{ expr: ts.Expression; env?: Env }> {
  return ctx.values
    .resolve(list)
    .flatMap((value) =>
      ts.isArrayLiteralExpression(value.node)
        ? value.node.elements.map((expr) => ({ expr, ...(value.env ? { env: value.env } : {}) }))
        : [],
    )
    .slice(0, MAX_ENTRIES);
}
