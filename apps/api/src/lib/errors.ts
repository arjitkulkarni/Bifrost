/**
 * Typed application errors. Services throw these; the error-handling middleware maps them to
 * HTTP responses with a stable `{ error: { code, message, requestId, details } }` body.
 * Anything that is not an AppError becomes a generic 500 so internals never leak.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
    public readonly expose = true,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, 'unauthorized', message);
export const forbidden = (message = 'You do not have permission to perform this action') =>
  new AppError(403, 'forbidden', message);
/** Also used for resources in another organisation, so their existence is not revealed. */
export const notFound = (resource = 'Resource') =>
  new AppError(404, 'not_found', `${resource} not found`);
export const conflict = (message: string, details?: unknown) =>
  new AppError(409, 'conflict', message, details);
export const unprocessable = (message: string, details?: unknown) =>
  new AppError(422, 'unprocessable', message, details);
export const tooManyRequests = (message = 'Too many requests, slow down') =>
  new AppError(429, 'rate_limited', message);
export const upstreamError = (provider: string, message: string, details?: unknown) =>
  new AppError(502, 'upstream_error', `${provider}: ${message}`, details);
export const serviceUnavailable = (message: string) => new AppError(503, 'unavailable', message);

export const isAppError = (e: unknown): e is AppError => e instanceof AppError;

/** Mongo duplicate-key error (E11000). */
export const isDuplicateKeyError = (e: unknown): boolean =>
  typeof e === 'object' && e !== null && 'code' in e && (e as { code?: number }).code === 11000;
