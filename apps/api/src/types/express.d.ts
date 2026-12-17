import type { Types } from 'mongoose';
import type { ApiKeyScope, Role } from '@bifrost/shared';

export type AuthContext =
  | {
      kind: 'user';
      userId: Types.ObjectId;
      organizationId: Types.ObjectId;
      role: Role;
      name: string;
      email: string;
    }
  | {
      kind: 'api_key';
      apiKeyId: Types.ObjectId;
      organizationId: Types.ObjectId;
      name: string;
      scopes: ApiKeyScope[];
    };

declare global {
  namespace Express {
    interface Request {
      /** Set by the `authenticate` middleware when a valid session cookie or API key is present. */
      auth?: AuthContext;
      /** Correlation id for logs and error responses. */
      requestId?: string;
    }
  }
}

export {};
