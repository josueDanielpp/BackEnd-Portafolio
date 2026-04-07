import type { Request } from 'express';
import type { AuthTokenPayload } from './auth-token-payload.interface';

export interface AuthenticatedRequest extends Request {
  user: AuthTokenPayload;
}
