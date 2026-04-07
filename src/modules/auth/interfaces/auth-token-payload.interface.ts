import type { Role } from '@prisma/client';

export interface AuthTokenPayload {
  sub: number;
  email: string;
  role: Role;
  sid: string;
  type: 'access' | 'refresh';
}
