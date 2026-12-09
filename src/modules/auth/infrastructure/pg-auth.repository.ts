import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { Role, SelfServiceRole } from '../../../common/auth/roles.js';
import { DatabaseService } from '../../../database/database.service.js';
import {
  AuthEventInput,
  AuthRepository,
  LockOutcome,
  NewRefreshToken,
  OneTimeTokenPurpose,
  RefreshTokenRecord,
  RevokeReason,
  UserRecord,
  UserStatus,
} from '../ports/auth.repository.js';

interface UserRow {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  phone: string | null;
  status: UserStatus;
  token_version: number;
  failed_login_count: number;
  locked_until: Date | null;
  roles: Role[];
}

interface RefreshRow {
  id: string;
  user_id: string;
  family_id: string;
  revoked_at: Date | null;
  revoke_reason: RevokeReason | null;
  idle_expires_at: Date;
  absolute_expires_at: Date;
}

/** Raised inside a transaction to roll it back when a rotation loses a race. */
class RotationConflict extends Error {}

const USER_SELECT = `
  SELECT u.id,
         u.email::text AS email,
         u.password_hash,
         u.full_name,
         u.phone,
         u.status,
         u.token_version,
         u.failed_login_count,
         u.locked_until,
         COALESCE(
           (SELECT array_agg(ur.role_code ORDER BY ur.role_code)
              FROM identity.user_roles ur
             WHERE ur.user_id = u.id
               AND ur.revoked_at IS NULL),
           '{}'::text[]) AS roles
    FROM identity.users u`;

/**
 * PostgreSQL adapter for AuthRepository. The SQL targets identity.* tables defined in
 * database/schema.sql. Every statement is parameterised.
 */
@Injectable()
export class PgAuthRepository implements AuthRepository {
  constructor(private readonly db: DatabaseService) {}

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    const result = await this.db.pool.query<UserRow>(
      `${USER_SELECT} WHERE u.email = $1::citext AND u.deleted_at IS NULL`,
      [email],
    );
    return result.rows[0] ? toUser(result.rows[0]) : null;
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    const result = await this.db.pool.query<UserRow>(
      `${USER_SELECT} WHERE u.id = $1 AND u.deleted_at IS NULL`,
      [userId],
    );
    return result.rows[0] ? toUser(result.rows[0]) : null;
  }

  async createSelfServiceUser(input: {
    email: string;
    passwordHash: string;
    fullName: string;
    phone: string | null;
    role: SelfServiceRole;
  }): Promise<string | null> {
    return this.db.transaction(async (client: PoolClient) => {
      const inserted = await client.query<{ id: string }>(
        `INSERT INTO identity.users (email, password_hash, full_name, phone, status)
         VALUES ($1::citext, $2, $3, $4, 'PENDING_VERIFICATION')
         ON CONFLICT (email) WHERE deleted_at IS NULL DO NOTHING
         RETURNING id`,
        [input.email, input.passwordHash, input.fullName, input.phone],
      );
      const userId = inserted.rows[0]?.id;
      if (!userId) return null;

      await client.query(
        `INSERT INTO identity.user_roles (user_id, role_code) VALUES ($1, $2)`,
        [userId, input.role],
      );
      return userId;
    });
  }

  async createOneTimeToken(input: {
    userId: string;
    purpose: OneTimeTokenPurpose;
    tokenHash: Buffer;
    expiresAt: Date;
    requestIp: string | null;
  }): Promise<void> {
    await this.db.pool.query(
      `INSERT INTO identity.one_time_tokens (user_id, purpose, token_hash, expires_at, request_ip)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        input.userId,
        input.purpose,
        input.tokenHash,
        input.expiresAt,
        input.requestIp,
      ],
    );
  }

  async consumeOneTimeToken(
    purpose: OneTimeTokenPurpose,
    tokenHash: Buffer,
  ): Promise<{ userId: string } | null> {
    const result = await this.db.pool.query<{ user_id: string }>(
      `UPDATE identity.one_time_tokens
          SET used_at = now()
        WHERE token_hash = $1
          AND purpose = $2
          AND used_at IS NULL
          AND expires_at > now()
        RETURNING user_id`,
      [tokenHash, purpose],
    );
    const userId = result.rows[0]?.user_id;
    return userId ? { userId } : null;
  }

  async markEmailVerified(userId: string): Promise<void> {
    await this.db.pool.query(
      `UPDATE identity.users
          SET status = 'ACTIVE',
              email_verified_at = COALESCE(email_verified_at, now()),
              updated_at = now()
        WHERE id = $1
          AND status = 'PENDING_VERIFICATION'`,
      [userId],
    );
  }

  async recordFailedLogin(
    userId: string,
    threshold: number,
    lockMinutes: number,
  ): Promise<LockOutcome> {
    // A lock that has expired starts a new counting window.
    const result = await this.db.pool.query<{
      failed_login_count: number;
      locked_until: Date | null;
    }>(
      `WITH current AS (
         SELECT id,
                CASE WHEN locked_until IS NOT NULL AND locked_until <= now()
                     THEN 0 ELSE failed_login_count END AS base
           FROM identity.users
          WHERE id = $1
          FOR UPDATE
       )
       UPDATE identity.users u
          SET failed_login_count = c.base + 1,
              locked_until = CASE WHEN c.base + 1 >= $2
                                  THEN now() + make_interval(mins => $3)
                                  ELSE NULL END,
              updated_at = now()
         FROM current c
        WHERE u.id = c.id
       RETURNING u.failed_login_count, u.locked_until`,
      [userId, threshold, lockMinutes],
    );
    const row = result.rows[0];
    if (!row) throw new Error(`recordFailedLogin: user ${userId} not found`);
    return {
      failedLoginCount: row.failed_login_count,
      lockedUntil: row.locked_until,
    };
  }

  async recordSuccessfulLogin(userId: string): Promise<void> {
    await this.db.pool.query(
      `UPDATE identity.users
          SET failed_login_count = 0,
              locked_until = NULL,
              last_login_at = now(),
              updated_at = now()
        WHERE id = $1`,
      [userId],
    );
  }

  async resetPassword(
    userId: string,
    passwordHash: string,
    event: AuthEventInput,
  ): Promise<void> {
    await this.db.transaction(async (client: PoolClient) => {
      await client.query(
        `UPDATE identity.users
            SET password_hash = $2,
                token_version = token_version + 1,
                failed_login_count = 0,
                locked_until = NULL,
                status = CASE WHEN status = 'PENDING_VERIFICATION' THEN 'ACTIVE' ELSE status END,
                email_verified_at = COALESCE(email_verified_at, now()),
                updated_at = now()
          WHERE id = $1`,
        [userId, passwordHash],
      );
      await client.query(
        `UPDATE identity.refresh_tokens
            SET revoked_at = now(), revoke_reason = 'PASSWORD_CHANGE'
          WHERE user_id = $1 AND revoked_at IS NULL`,
        [userId],
      );
      await insertEvent(client, event);
    });
  }

  async insertRefreshToken(token: NewRefreshToken): Promise<void> {
    await this.db.pool.query(
      `INSERT INTO identity.refresh_tokens
         (user_id, family_id, token_hash, issued_at, idle_expires_at, absolute_expires_at, user_agent, ip_address)
       VALUES ($1, $2, $3, now(), $4, $5, $6, $7)`,
      [
        token.userId,
        token.familyId,
        token.tokenHash,
        token.idleExpiresAt,
        token.absoluteExpiresAt,
        token.userAgent,
        token.ipAddress,
      ],
    );
  }

  async findRefreshTokenByHash(
    tokenHash: Buffer,
  ): Promise<RefreshTokenRecord | null> {
    const result = await this.db.pool.query<RefreshRow>(
      `SELECT id, user_id, family_id, revoked_at, revoke_reason, idle_expires_at, absolute_expires_at
         FROM identity.refresh_tokens
        WHERE token_hash = $1`,
      [tokenHash],
    );
    const row = result.rows[0];
    return row ? toRefresh(row) : null;
  }

  async rotateRefreshToken(
    previousId: string,
    next: NewRefreshToken,
  ): Promise<boolean> {
    try {
      await this.db.transaction(async (client: PoolClient) => {
        const inserted = await client.query<{ id: string }>(
          `INSERT INTO identity.refresh_tokens
             (user_id, family_id, token_hash, issued_at, idle_expires_at, absolute_expires_at, user_agent, ip_address)
           VALUES ($1, $2, $3, now(), $4, $5, $6, $7)
           RETURNING id`,
          [
            next.userId,
            next.familyId,
            next.tokenHash,
            next.idleExpiresAt,
            next.absoluteExpiresAt,
            next.userAgent,
            next.ipAddress,
          ],
        );
        const newId = inserted.rows[0]?.id;
        const revoked = await client.query(
          `UPDATE identity.refresh_tokens
              SET revoked_at = now(), revoke_reason = 'ROTATED', replaced_by_id = $2
            WHERE id = $1 AND revoked_at IS NULL`,
          [previousId, newId],
        );
        if (revoked.rowCount !== 1) throw new RotationConflict();
      });
      return true;
    } catch (error) {
      if (error instanceof RotationConflict) return false;
      throw error;
    }
  }

  async revokeFamily(familyId: string, reason: RevokeReason): Promise<void> {
    await this.db.pool.query(
      `UPDATE identity.refresh_tokens
          SET revoked_at = now(), revoke_reason = $2
        WHERE family_id = $1 AND revoked_at IS NULL`,
      [familyId, reason],
    );
  }

  async revokeFamilyByTokenHash(
    tokenHash: Buffer,
    reason: RevokeReason,
  ): Promise<string | null> {
    return this.db.transaction(async (client: PoolClient) => {
      const owner = await client.query<{ user_id: string; family_id: string }>(
        `SELECT user_id, family_id FROM identity.refresh_tokens WHERE token_hash = $1`,
        [tokenHash],
      );
      const row = owner.rows[0];
      if (!row) return null;
      await client.query(
        `UPDATE identity.refresh_tokens
            SET revoked_at = now(), revoke_reason = $2
          WHERE family_id = $1 AND revoked_at IS NULL`,
        [row.family_id, reason],
      );
      return row.user_id;
    });
  }

  async insertAuthEvent(event: AuthEventInput): Promise<void> {
    await insertEvent(this.db.pool, event);
  }
}

type Queryable = Pick<PoolClient, 'query'>;

async function insertEvent(
  target: Queryable,
  event: AuthEventInput,
): Promise<void> {
  await target.query(
    `INSERT INTO identity.auth_events
       (occurred_at, user_id, event_type, identifier_hash, ip_address, user_agent, request_id)
     VALUES (now(), $1, $2, $3, $4, $5, $6)`,
    [
      event.userId,
      event.eventType,
      event.identifierHash,
      event.ipAddress,
      event.userAgent,
      event.requestId,
    ],
  );
}

function toUser(row: UserRow): UserRecord {
  return {
    id: row.id,
    email: row.email,
    passwordHash: row.password_hash,
    fullName: row.full_name,
    phone: row.phone,
    status: row.status,
    tokenVersion: row.token_version,
    failedLoginCount: row.failed_login_count,
    lockedUntil: row.locked_until,
    roles: row.roles,
  };
}

function toRefresh(row: RefreshRow): RefreshTokenRecord {
  return {
    id: row.id,
    userId: row.user_id,
    familyId: row.family_id,
    revokedAt: row.revoked_at,
    revokeReason: row.revoke_reason,
    idleExpiresAt: row.idle_expires_at,
    absoluteExpiresAt: row.absolute_expires_at,
  };
}
