import { isApiError } from '@/lib/api';

/** Rejection of a read or a change in the sample workspace. `message` is written for the person using the app. */
export class WorkspaceError extends Error {
  readonly code: 'not_found' | 'forbidden' | 'conflict' | 'invalid';

  constructor(code: WorkspaceError['code'], message: string) {
    super(message);
    this.name = 'WorkspaceError';
    this.code = code;
  }
}

export const isWorkspaceError = (e: unknown): e is WorkspaceError => e instanceof WorkspaceError;

/**
 * For reads of a single thing by its id: there is nothing at this address, in either workspace. An
 * id that the API calls malformed counts too, because a reader cannot tell the difference.
 */
export const isNotFound = (e: unknown): boolean =>
  isWorkspaceError(e)
    ? e.code === 'not_found'
    : isApiError(e) && (e.status === 404 || e.status === 400 || e.status === 422);

/** The thing changed since it was read, for example because the branch moved to a new commit. */
export const isConflict = (e: unknown): boolean =>
  isWorkspaceError(e) ? e.code === 'conflict' : isApiError(e) && e.status === 409;

/** The role does not allow it. */
export const isForbidden = (e: unknown): boolean =>
  isWorkspaceError(e) ? e.code === 'forbidden' : isApiError(e) && e.status === 403;

/** No definite answer: the API was unreachable, failed, or asked to slow down. */
export const isTemporary = (e: unknown): boolean =>
  isApiError(e) && (e.status === 0 || e.status === 429 || e.status >= 500);
