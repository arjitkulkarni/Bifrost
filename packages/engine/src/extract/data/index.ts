import type { DbAccess, DbModelInfo, MigrationInfo } from '../../types';
import type { ExtractContext } from '../core/context';
import type { TemplateEvaluator } from '../core/templates';
import { CollectionFinder, extractAccesses } from './accesses';
import { extractMigrations } from './migrations';
import { ModelFinder } from './models';

/** Database models, the product code that uses their collections, and the migrations. */
export function extractDatabase(
  ctx: ExtractContext,
  templates: TemplateEvaluator,
): { dbModels: DbModelInfo[]; dbAccesses: DbAccess[]; migrations: MigrationInfo[] } {
  const models = new ModelFinder(ctx, templates);
  const collections = new CollectionFinder(ctx, templates, models);
  return {
    dbModels: models.models,
    dbAccesses: extractAccesses(ctx, templates, collections),
    migrations: extractMigrations(ctx, templates, collections),
  };
}
