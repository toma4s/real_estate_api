import type { Role, SelfServiceRole } from '../../../common/auth/roles.js';

export type UserStatus =
  'PENDING_VERIFICATION' | 'ACTIVE' | 'LOCKED' | 'DISABLED' | 'ANONYMIZED';
export type OneTimeTokenPurpose = 'EMAIL_VERIFY' | 'PASSWORD_RESET';
export type RevokeReason =
  'ROTATED' | 'LOGOUT' | 'REUSE_DETECTED' | 'PASSWORD_CHANGE' | 'ADMIN_DISABLE';
export type AuthEventType =
  | 'LOGIN_SUCCESS'
  | 'LOGIN_FAILURE'
  | 'LOCKOUT'
  | 'LOGOUT'
  | 'REFRESH_REUSE_DETECTED'
  | 'PASSWORD_RESET_REQUESTED'
  | 'PASSWORD_CHANGED';

export interface UserRecord {
  id: string;
  email: string;
  passwordHash: string;
  fullName: string;
  phone: string | null;
  status: UserStatus;
  tokenVersion: number;
  failedLoginCount: number;
  lockedUntil: Date | null;
  roles: Role[];
}

export interface RefreshTokenRecord {
  id: string;
  userId: string;
  familyId: string;
  revokedAt: Date | null;
  revokeReason: RevokeReason | null;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
}

export interface NewRefreshToken {
  userId: string;
  familyId: string;
  tokenHash: Buffer;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  userAgent: string | null;
  ipAddress: string | null;
}

export interface AuthEventInput {
  userId: string | null;
  eventType: AuthEventType;
  identifierHash: Buffer | null;
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export interface LockOutcome {
  failedLoginCount: number;
  lockedUntil: Date | null;
}

/**
 * Persistence port for authentication. The PostgreSQL adapter implements it.
 * Methods that change more than one row run in a single transaction.
 */
export interface AuthRepository {
  findUserByEmail(email: string): Promise<UserRecord | null>;
  findUserById(userId: string): Promise<UserRecord | null>;

  /** Returns the new user's id, or null when a live account already uses the email. */
  createSelfServiceUser(input: {
    email: string;
    passwordHash: string;
    fullName: string;
    phone: string | null;
    role: SelfServiceRole;
  }): Promise<string | null>;

  createOneTimeToken(input: {
    userId: string;
    purpose: OneTimeTokenPurpose;
    tokenHash: Buffer;
    expiresAt: Date;
    requestIp: string | null;
  }): Promise<void>;

  /** Atomically marks an unused, unexpired token as used. Returns the owner, or null. */
  consumeOneTimeToken(
    purpose: OneTimeTokenPurpose,
    tokenHash: Buffer,
  ): Promise<{ userId: string } | null>;

  markEmailVerified(userId: string): Promise<void>;

  /** Increments the failure counter and locks the account when the threshold is reached. */
  recordFailedLogin(
    userId: string,
    threshold: number,
    lockMinutes: number,
  ): Promise<LockOutcome>;
  recordSuccessfulLogin(userId: string): Promise<void>;

  /** Sets a new password, invalidates access tokens, and revokes every refresh token. */
  resetPassword(
    userId: string,
    passwordHash: string,
    event: AuthEventInput,
  ): Promise<void>;

  insertRefreshToken(token: NewRefreshToken): Promise<void>;
  findRefreshTokenByHash(tokenHash: Buffer): Promise<RefreshTokenRecord | null>;

  /**
   * Replaces a refresh token with a new one in the same family. Returns false if the
   * previous token was already revoked, which means a concurrent or replayed request.
   */
  rotateRefreshToken(
    previousId: string,
    next: NewRefreshToken,
  ): Promise<boolean>;

  revokeFamily(familyId: string, reason: RevokeReason): Promise<void>;
  revokeFamilyByTokenHash(
    tokenHash: Buffer,
    reason: RevokeReason,
  ): Promise<string | null>;

  insertAuthEvent(event: AuthEventInput): Promise<void>;
}
