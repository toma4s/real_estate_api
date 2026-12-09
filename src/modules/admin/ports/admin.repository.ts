import type { Role } from '../../../common/auth/roles.js';

export const ACCOUNT_STATUSES = ['ACTIVE', 'DISABLED'] as const;
export type ManagedStatus = (typeof ACCOUNT_STATUSES)[number];

export interface ManagedUser {
  id: string;
  email: string;
  fullName: string;
  status: string;
  roles: Role[];
  createdAt: string;
}

export interface InvitationRecord {
  id: string;
  email: string;
  roleCode: Role;
  expiresAt: Date;
  acceptedAt: Date | null;
  revokedAt: Date | null;
}

export interface AdminRepository {
  listUsers(filter: {
    role?: Role;
    status?: string;
    limit: number;
    offset: number;
  }): Promise<ManagedUser[]>;
  findUser(userId: string): Promise<ManagedUser | null>;
  emailInUse(email: string): Promise<boolean>;
  /** Returns false when the user already holds the role without a revocation. */
  grantRole(
    userId: string,
    roleCode: Role,
    grantedByUserId: string,
  ): Promise<boolean>;
  /** Returns false when the user does not hold the role. */
  revokeRole(
    userId: string,
    roleCode: Role,
    revokedByUserId: string,
  ): Promise<boolean>;
  countActiveAdmins(): Promise<number>;
  /** Active organizations, for choosing where an agent belongs. */
  listOrganizations(): Promise<{ id: string; name: string }[]>;
  /** Changing to DISABLED also bumps the token version, so access tokens stop working. */
  setStatus(userId: string, status: ManagedStatus): Promise<boolean>;
  createInvitation(input: {
    email: string;
    roleCode: Role;
    tokenHash: Buffer;
    expiresAt: Date;
    invitedByUserId: string;
  }): Promise<string>;
  findInvitationByHash(tokenHash: Buffer): Promise<InvitationRecord | null>;
  /**
   * Creates the account from an invitation in one transaction. Returns null when the
   * invitation is no longer usable (already accepted, revoked, or expired).
   */
  acceptInvitation(input: {
    invitationId: string;
    email: string;
    roleCode: Role;
    fullName: string;
    passwordHash: string;
  }): Promise<string | null>;
}

export const ADMIN_REPOSITORY = Symbol('ADMIN_REPOSITORY');
