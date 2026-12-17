import type { Model, Types } from 'mongoose';
import { notFound } from './errors';

/**
 * Tenant isolation. Every tenant-owned document carries `organizationId`, and every lookup by
 * id must include it. A document belonging to another organisation is reported as 404 so its
 * existence is never confirmed. Use these helpers instead of `findById` in route handlers.
 */
export async function findOwned<T extends { organizationId: Types.ObjectId }>(
  model: Model<T>,
  organizationId: Types.ObjectId | string,
  id: Types.ObjectId | string,
  resource: string,
  projection?: string,
) {
  const doc = await model.findOne({ _id: id, organizationId } as never, projection).exec();
  if (!doc) throw notFound(resource);
  return doc;
}

export async function findOwnedLean<T extends { organizationId: Types.ObjectId }>(
  model: Model<T>,
  organizationId: Types.ObjectId | string,
  id: Types.ObjectId | string,
  resource: string,
) {
  const doc = await model
    .findOne({ _id: id, organizationId } as never)
    .lean<T>()
    .exec();
  if (!doc) throw notFound(resource);
  return doc;
}
