import ts from 'typescript6';
import { memberAccess, propertyNameText } from '../core/ast';
import type { ExtractContext } from '../core/context';
import type { Template, TemplateEvaluator } from '../core/templates';
import { externalMember, type Env, type Value } from '../core/values';

/** HTTP clients that were created with settings of their own, and the base address in them. */

/** A client that was created with settings of its own. */
export interface Instance {
  base?: Template[];
  hiddenBase: boolean;
  result?: 'unknown';
}

export const HTTP_PACKAGES = new Set([
  'ky',
  'got',
  'ofetch',
  'wretch',
  'superagent',
  '@angular/common/http',
]);

export class ClientInstances {
  private axiosDefaultBase: Template[] | undefined | null = null;

  constructor(
    private readonly ctx: ExtractContext,
    private readonly templates: TemplateEvaluator,
  ) {}

  /** `axios.create({ baseURL })`, `ky.create({ prefixUrl })`, wherever it was created. */
  of(values: readonly Value[]): Instance | undefined {
    for (const { node, env } of values) {
      if (!ts.isCallExpression(node)) continue;
      const external = this.ctx.values.externalOf(node.expression, env);
      if (!external) continue;
      const isAxios = external.module === 'axios';
      if (!isAxios && !HTTP_PACKAGES.has(external.module)) continue;
      if (!/^(?:create|extend)$/.test(externalMember(external))) continue;
      const result = isAxios ? {} : { result: 'unknown' as const };
      const config = node.arguments[0];
      if (!config) return { ...result, hiddenBase: false };
      for (const value of this.ctx.values.resolve(config, env)) {
        if (!ts.isObjectLiteralExpression(value.node)) continue;
        const base =
          this.property(value, 'baseURL') ??
          this.property(value, 'prefixUrl') ??
          this.property(value, 'prefix');
        return base
          ? { ...result, base: this.templates.evaluate(base.node, base.env), hiddenBase: false }
          : { ...result, hiddenBase: false };
      }
      return { ...result, hiddenBase: true };
    }
    return undefined;
  }

  /** `axios.defaults.baseURL = …` anywhere in the repository. */
  defaultBase(): { base?: Template[] } {
    if (this.axiosDefaultBase === null) {
      this.axiosDefaultBase = undefined;
      for (const id of this.ctx.index.identifiersNamed('baseURL')) {
        const access = memberAccess(id.parent);
        const assignment = id.parent.parent;
        if (
          !access ||
          memberAccess(access.target)?.name !== 'defaults' ||
          !ts.isBinaryExpression(assignment)
        )
          continue;
        if (assignment.left === id.parent)
          this.axiosDefaultBase = this.templates.evaluate(assignment.right);
      }
    }
    return this.axiosDefaultBase ? { base: this.axiosDefaultBase } : {};
  }

  /** The package whose function or class created the value: `createClient()` from "redis". */
  creatorModule(values: readonly Value[]): string | undefined {
    for (const { node, env } of values) {
      if (!ts.isCallExpression(node) && !ts.isNewExpression(node)) continue;
      const external = this.ctx.values.externalOf(node.expression, env);
      if (external) return external.module;
    }
    return undefined;
  }

  /**
   * An option as it is written. Following it further would lose `process.env.API_URL`, which has no
   * value here but is exactly what identifies a configured base URL.
   */
  property(object: Value, name: string): { node: ts.Expression; env?: Env } | undefined {
    const scope = object.env ? { env: object.env } : {};
    const literal = object.node as ts.ObjectLiteralExpression;
    const written = literal.properties.findLast(
      (p) => !ts.isSpreadAssignment(p) && propertyNameText(p.name) === name,
    );
    if (written && ts.isPropertyAssignment(written)) return { node: written.initializer, ...scope };
    if (written && ts.isShorthandPropertyAssignment(written))
      return { node: written.name, ...scope };
    for (const value of this.ctx.values.member(object, name)) {
      if (value.absent || !ts.isExpression(value.node)) continue;
      return { node: value.node, ...(value.env ? { env: value.env } : {}) };
    }
    return undefined;
  }
}
