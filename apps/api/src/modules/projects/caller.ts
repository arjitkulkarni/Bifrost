import type { Request } from 'express';
import type { Types } from 'mongoose';
import { getUser } from '../../middleware/auth';
import { auditRequest } from '../auth/requestContext';

/** Who asks for a change. Services get this instead of the request. */
export interface Caller {
  organizationId: Types.ObjectId;
  userId: Types.ObjectId;
  actor: { type: 'user'; id: string; name: string };
  audit(
    action: string,
    target: { type: 'project' | 'repository' | 'component'; id: Types.ObjectId },
    metadata: Record<string, unknown>,
  ): Promise<void>;
}

export function callerOf(req: Request): Caller {
  const { organizationId, userId, name } = getUser(req);
  return {
    organizationId,
    userId,
    actor: { type: 'user', id: String(userId), name },
    audit: (action, { type, id }, metadata) =>
      auditRequest(req, { organizationId, action, target: { type, id: String(id) }, metadata }),
  };
}
