import type { Request } from 'express';
import type { Role } from './roles.js';

/** The authenticated caller, built from a verified access token and fresh database state. */
export interface Actor {
  userId: string;
  roles: Role[];
  tokenVersion: number;
  sessionId: string;
}

export type AuthenticatedRequest = Request & { actor?: Actor };
