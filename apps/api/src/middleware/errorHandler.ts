import type { ErrorRequestHandler, RequestHandler } from 'express';
import mongoose from 'mongoose';
import { ZodError } from 'zod';
import type { ApiErrorBody } from '@bifrost/shared';
import { isAppError, isDuplicateKeyError } from '../lib/errors';
import { logger } from '../lib/logger';

/** Uniform JSON error envelope. Internal details never leak: 5xx responses carry a generic message. */

export const notFoundHandler: RequestHandler = (req, res) => {
  const body: ApiErrorBody = {
    error: {
      code: 'not_found',
      message: `No route for ${req.method} ${req.path}`,
      requestId: req.requestId,
    },
  };
  res.status(404).json(body);
};

export const errorHandler: ErrorRequestHandler = (err, req, res, _next) => {
  const requestId = req.requestId;
  let status = 500;
  let code = 'internal_error';
  let message = 'Something went wrong. The error has been logged.';
  let details: unknown;

  if (err instanceof ZodError) {
    status = 400;
    code = 'validation_error';
    message = 'The request is invalid';
    details = err.issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
  } else if (isAppError(err)) {
    status = err.status;
    code = err.code;
    message = err.expose || err.status < 500 ? err.message : message;
    details = err.details;
  } else if (err instanceof mongoose.Error.CastError) {
    status = 404;
    code = 'not_found';
    message = 'Resource not found';
  } else if (err instanceof mongoose.Error.ValidationError) {
    status = 400;
    code = 'validation_error';
    message = 'The request is invalid';
    details = Object.values(err.errors).map((e) => ({ path: e.path, message: e.message }));
  } else if (isDuplicateKeyError(err)) {
    status = 409;
    code = 'conflict';
    message = 'A resource with these values already exists';
  } else if (
    typeof err === 'object' &&
    err &&
    'type' in err &&
    typeof (err as { status?: unknown }).status === 'number'
  ) {
    // body-parser errors (entity.parse.failed, entity.too.large, ...)
    const e = err as { status: number; type: string };
    status = e.status;
    code = e.type === 'entity.too.large' ? 'payload_too_large' : 'bad_request';
    message =
      e.type === 'entity.too.large' ? 'Request body is too large' : 'Malformed request body';
  }

  if (status >= 500) logger.error({ err, requestId, path: req.path }, 'unhandled error');
  else logger.debug({ code, status, path: req.path }, 'request error');

  const body: ApiErrorBody = {
    error: { code, message, requestId, ...(details !== undefined ? { details } : {}) },
  };
  res.status(status).json(body);
};
