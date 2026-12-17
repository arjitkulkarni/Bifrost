import type { Request } from 'express';
import { Types } from 'mongoose';
import type { z } from 'zod';
import { notFound } from './errors';

/**
 * Request parsing helpers. Each throws a ZodError on invalid input, which the error handler
 * turns into a 400 with field-level issues. Express 5 makes `req.query` read-only, so parsed
 * values are returned rather than written back onto the request.
 */
export const parseBody = <S extends z.ZodType>(req: Request, schema: S): z.infer<S> =>
  schema.parse(req.body ?? {});
export const parseQuery = <S extends z.ZodType>(req: Request, schema: S): z.infer<S> =>
  schema.parse(req.query ?? {});

/** Validate a route param as an ObjectId; invalid ids are a 404, not a 500 CastError. */
export function objectIdParam(req: Request, name = 'id', resource = 'Resource'): Types.ObjectId {
  const raw = req.params[name];
  if (
    typeof raw !== 'string' ||
    !Types.ObjectId.isValid(raw) ||
    String(new Types.ObjectId(raw)) !== raw.toLowerCase()
  ) {
    throw notFound(resource);
  }
  return new Types.ObjectId(raw);
}

export const toObjectId = (id: string | Types.ObjectId): Types.ObjectId =>
  typeof id === 'string' ? new Types.ObjectId(id) : id;

export const iso = (d: Date | null | undefined): string | null => (d ? d.toISOString() : null);
