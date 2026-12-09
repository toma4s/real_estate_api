import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Role } from '../../../common/auth/roles.js';
import { DatabaseService } from '../../../database/database.service.js';
import {
  AdminRepository,
  InvitationRecord,
  ManagedStatus,
  ManagedUser,
} from '../ports/admin.repository.js';

interface UserRow {
  id: string;
  email: string;
  full_name: string;
  status: string;
  roles: Role[];
  created_at: Date;
}

const USER_SELECT = `
  SELECT u.id,
         u.email::text AS email,
         u.full_name,
         u.status,
         COALESCE((SELECT array_agg(ur.role_code ORDER BY ur.role_code)
                     FROM identity.user_roles ur
                    WHERE ur.user_id = u.id AND ur.revoked_at IS NULL), '{}'::text[]) AS roles,
         u.created_at
    FROM identity.users u`;

/** PostgreSQL adapter for the administration use cases. Every statement is parameterised. */
@Injectable()
export class PgAdminRepository implements AdminRepository {
  constructor(private readonly db: DatabaseService) {}

  async listUsers(filter: {
    role?: Role;
    status?: string;
    limit: number;
    offset: number;
  }): Promise<ManagedUser[]> {
    const result = await this.db.pool.query<UserRow>(
      `${USER_SELECT}
        WHERE u.deleted_at IS NULL
          AND u.status <> 'ANONYMIZED'
          AND ($1::text IS NULL OR u.status = $1)
          AND ($2::text IS NULL OR EXISTS (
                SELECT 1 FROM identity.user_roles r
                 WHERE r.user_id = u.id AND r.role_code = $2 AND r.revoked_at IS NULL))
        ORDER BY u.created_at DESC, u.id
        LIMIT $3 OFFSET $4`,
      [filter.status ?? null, filter.role ?? null, filter.limit, filter.offset],
    );
    return result.rows.map(toManagedUser);
  }

  async findUser(userId: string): Promise<ManagedUser | null> {
    const result = await this.db.pool.query<UserRow>(
      `${USER_SELECT} WHERE u.id = $1 AND u.deleted_at IS NULL AND u.status <> 'ANONYMIZED'`,
      [userId],
    );
    return result.rows[0] ? toManagedUser(result.rows[0]) : null;
  }

  async emailInUse(email: string): Promise<boolean> {
    const result = await this.db.pool.query(
      `SELECT 1 FROM identity.users WHERE email = $1::citext AND deleted_at IS NULL`,
      [email],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async grantRole(
    userId: string,
    roleCode: Role,
    grantedByUserId: string,
  ): Promise<boolean> {
    try {
      await this.db.pool.query(
        `INSERT INTO identity.user_roles (user_id, role_code, granted_by_user_id)
         VALUES ($1, $2, $3)`,
        [userId, roleCode, grantedByUserId],
      );
      return true;
    } catch (error) {
      // 23505: the partial unique index on live grants already holds this role.
      if ((error as { code?: string }).code === '23505') return false;
      throw error;
    }
  }

  async revokeRole(
    userId: string,
    roleCode: Role,
    revokedByUserId: string,
  ): Promise<boolean> {
    const result = await this.db.pool.query(
      `UPDATE identity.user_roles
          SET revoked_at = now(), revoked_by_user_id = $3
        WHERE user_id = $1 AND role_code = $2 AND revoked_at IS NULL`,
      [userId, roleCode, revokedByUserId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async listOrganizations(): Promise<{ id: string; name: string }[]> {
    const result = await this.db.pool.query<{ id: string; name: string }>(
      `SELECT id, name FROM identity.organizations
        WHERE deleted_at IS NULL AND status = 'ACTIVE'
        ORDER BY name`,
    );
    return result.rows;
  }

  async countActiveAdmins(): Promise<number> {
    const result = await this.db.pool.query<{ n: number }>(
      `SELECT count(*)::int AS n
         FROM identity.user_roles r
         JOIN identity.users u ON u.id = r.user_id
        WHERE r.role_code = 'ADMIN' AND r.revoked_at IS NULL
          AND u.status = 'ACTIVE' AND u.deleted_at IS NULL`,
    );
    return result.rows[0]?.n ?? 0;
  }

  async setStatus(userId: string, status: ManagedStatus): Promise<boolean> {
    const result = await this.db.pool.query(
      `UPDATE identity.users
          SET status = $2,
              token_version = token_version + CASE WHEN $2 = 'DISABLED' THEN 1 ELSE 0 END,
              updated_at = now()
        WHERE id = $1 AND deleted_at IS NULL AND status <> 'ANONYMIZED'`,
      [userId, status],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async createInvitation(input: {
    email: string;
    roleCode: Role;
    tokenHash: Buffer;
    expiresAt: Date;
    invitedByUserId: string;
  }): Promise<string> {
    const result = await this.db.pool.query<{ id: string }>(
      `INSERT INTO identity.user_invitations (email, role_code, invited_by_user_id, token_hash, expires_at)
       VALUES ($1::citext, $2, $3, $4, $5)
       RETURNING id`,
      [
        input.email,
        input.roleCode,
        input.invitedByUserId,
        input.tokenHash,
        input.expiresAt,
      ],
    );
    return result.rows[0]!.id;
  }

  async findInvitationByHash(
    tokenHash: Buffer,
  ): Promise<InvitationRecord | null> {
    const result = await this.db.pool.query<{
      id: string;
      email: string;
      role_code: Role;
      expires_at: Date;
      accepted_at: Date | null;
      revoked_at: Date | null;
    }>(
      `SELECT id, email::text AS email, role_code, expires_at, accepted_at, revoked_at
         FROM identity.user_invitations
        WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      email: row.email,
      roleCode: row.role_code,
      expiresAt: row.expires_at,
      acceptedAt: row.accepted_at,
      revokedAt: row.revoked_at,
    };
  }

  async acceptInvitation(input: {
    invitationId: string;
    email: string;
    roleCode: Role;
    fullName: string;
    passwordHash: string;
  }): Promise<string | null> {
    return this.db.transaction(async (client: PoolClient) => {
      // Claim the invitation first. Only one request can flip accepted_at, so a token works once.
      const claimed = await client.query(
        `UPDATE identity.user_invitations
            SET accepted_at = now()
          WHERE id = $1 AND accepted_at IS NULL AND revoked_at IS NULL AND expires_at > now()
          RETURNING id`,
        [input.invitationId],
      );
      if ((claimed.rowCount ?? 0) === 0) return null;

      const user = await client.query<{ id: string }>(
        `INSERT INTO identity.users (email, password_hash, full_name, status, email_verified_at)
         VALUES ($1::citext, $2, $3, 'ACTIVE', now())
         RETURNING id`,
        [input.email, input.passwordHash, input.fullName],
      );
      const userId = user.rows[0]!.id;
      await client.query(
        `INSERT INTO identity.user_roles (user_id, role_code) VALUES ($1, $2)`,
        [userId, input.roleCode],
      );
      return userId;
    });
  }
}

function toManagedUser(row: UserRow): ManagedUser {
  return {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    status: row.status,
    roles: row.roles,
    createdAt: row.created_at.toISOString(),
  };
}
