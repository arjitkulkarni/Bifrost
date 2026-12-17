/**
 * Everything the screens know about data. Reads are React Query queries that return the DTOs of
 * the REST contract; changes are mutations that reject with a message written for the reader.
 *
 * Every hook works on the workspace that is on screen (see ../view): the sample in this browser or
 * the signed-in organisation behind the API. The few that exist for only one of the two say so,
 * and their screens ask useIsLive first.
 */

export { useActingUser, useIsLive, useWorkspaceView } from '../view';
export { setActingUser, hasRole, SAMPLE_ACTOR, type Actor } from '../actor';
export { AUDIT_ACTIONS, AUDIT_TARGET_TYPES } from '../audit';
export { CANONICAL_PULL_REQUEST_ID } from '../ids';
export {
  isConflict,
  isForbidden,
  isNotFound,
  isTemporary,
  isWorkspaceError,
  WorkspaceError,
} from '../errors';
export { isExplanationPending } from '../live/report';

export * from './projects';
export * from './pulls';
export * from './releases';
export * from './audit';
export * from './automations';
export * from './organization';
