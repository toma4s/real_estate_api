import { randomUUID } from 'node:crypto';
import type { Role, SelfServiceRole } from '../../src/common/auth/roles.js';
import type {
  AuthEventInput,
  AuthRepository,
  LockOutcome,
  NewRefreshToken,
  OneTimeTokenPurpose,
  RefreshTokenRecord,
  RevokeReason,
  UserRecord,
} from '../../src/modules/auth/ports/auth.repository.js';

interface StoredToken {
  id: string;
  userId: string;
  familyId: string;
  tokenHash: string;
  idleExpiresAt: Date;
  absoluteExpiresAt: Date;
  revokedAt: Date | null;
  revokeReason: RevokeReason | null;
  replacedById: string | null;
}

/**
 * Unit-test double for AuthRepository. It mirrors the semantics the PostgreSQL adapter
 * relies on (unique emails, single-use tokens, atomic rotation), so service tests can
 * focus on the rules. The integration tests cover the SQL itself.
 */
export class InMemoryAuthRepository implements AuthRepository {
  readonly users = new Map<string, UserRecord>();
  readonly tokens = new Map<string, StoredToken>();
  readonly oneTimeTokens: {
    userId: string;
    purpose: OneTimeTokenPurpose;
    hash: string;
    expiresAt: Date;
    usedAt: Date | null;
  }[] = [];
  readonly events: AuthEventInput[] = [];

  addUser(
    partial: Partial<UserRecord> & { email: string; passwordHash: string },
  ): UserRecord {
    const user: UserRecord = {
      id: partial.id ?? randomUUID(),
      email: partial.email.toLowerCase(),
      passwordHash: partial.passwordHash,
      fullName: partial.fullName ?? 'Sample Person',
      phone: partial.phone ?? null,
      status: partial.status ?? 'ACTIVE',
      tokenVersion: partial.tokenVersion ?? 0,
      failedLoginCount: partial.failedLoginCount ?? 0,
      lockedUntil: partial.lockedUntil ?? null,
      roles: partial.roles ?? ['OWNER'],
    };
    this.users.set(user.id, user);
    return user;
  }

  async findUserByEmail(email: string): Promise<UserRecord | null> {
    return (
      [...this.users.values()].find((u) => u.email === email.toLowerCase()) ??
      null
    );
  }

  async findUserById(userId: string): Promise<UserRecord | null> {
    return this.users.get(userId) ?? null;
  }

  async createSelfServiceUser(input: {
    email: string;
    passwordHash: string;
    fullName: string;
    phone: string | null;
    role: SelfServiceRole;
  }): Promise<string | null> {
    if (await this.findUserByEmail(input.email)) return null;
    const user = this.addUser({
      email: input.email,
      passwordHash: input.passwordHash,
      fullName: input.fullName,
      phone: input.phone,
      status: 'PENDING_VERIFICATION',
      roles: [input.role as Role],
    });
    return user.id;
  }

  async createOneTimeToken(input: {
    userId: string;
    purpose: OneTimeTokenPurpose;
    tokenHash: Buffer;
    expiresAt: Date;
    requestIp: string | null;
  }): Promise<void> {
    this.oneTimeTokens.push({
      userId: input.userId,
      purpose: input.purpose,
      hash: input.tokenHash.toString('hex'),
      expiresAt: input.expiresAt,
      usedAt: null,
    });
  }

  async consumeOneTimeToken(
    purpose: OneTimeTokenPurpose,
    tokenHash: Buffer,
  ): Promise<{ userId: string } | null> {
    const hex = tokenHash.toString('hex');
    const row = this.oneTimeTokens.find(
      (t) =>
        t.purpose === purpose &&
        t.hash === hex &&
        t.usedAt === null &&
        t.expiresAt.getTime() > Date.now(),
    );
    if (!row) return null;
    row.usedAt = new Date();
    return { userId: row.userId };
  }

  async markEmailVerified(userId: string): Promise<void> {
    const user = this.users.get(userId);
    if (user && user.status === 'PENDING_VERIFICATION') user.status = 'ACTIVE';
  }

  async recordFailedLogin(
    userId: string,
    threshold: number,
    lockMinutes: number,
  ): Promise<LockOutcome> {
    const user = this.users.get(userId) as UserRecord;
    const base =
      user.lockedUntil && user.lockedUntil.getTime() <= Date.now()
        ? 0
        : user.failedLoginCount;
    user.failedLoginCount = base + 1;
    user.lockedUntil =
      user.failedLoginCount >= threshold
        ? new Date(Date.now() + lockMinutes * 60_000)
        : null;
    return {
      failedLoginCount: user.failedLoginCount,
      lockedUntil: user.lockedUntil,
    };
  }

  async recordSuccessfulLogin(userId: string): Promise<void> {
    const user = this.users.get(userId) as UserRecord;
    user.failedLoginCount = 0;
    user.lockedUntil = null;
  }

  async resetPassword(
    userId: string,
    passwordHash: string,
    event: AuthEventInput,
  ): Promise<void> {
    const user = this.users.get(userId) as UserRecord;
    user.passwordHash = passwordHash;
    user.tokenVersion += 1;
    user.failedLoginCount = 0;
    user.lockedUntil = null;
    if (user.status === 'PENDING_VERIFICATION') user.status = 'ACTIVE';
    for (const token of this.tokens.values()) {
      if (token.userId === userId && token.revokedAt === null) {
        token.revokedAt = new Date();
        token.revokeReason = 'PASSWORD_CHANGE';
      }
    }
    this.events.push(event);
  }

  async insertRefreshToken(token: NewRefreshToken): Promise<void> {
    this.storeToken(token);
  }

  async findRefreshTokenByHash(
    tokenHash: Buffer,
  ): Promise<RefreshTokenRecord | null> {
    const stored = this.tokens.get(tokenHash.toString('hex'));
    return stored ? toRecord(stored) : null;
  }

  async rotateRefreshToken(
    previousId: string,
    next: NewRefreshToken,
  ): Promise<boolean> {
    const previous = [...this.tokens.values()].find((t) => t.id === previousId);
    if (!previous || previous.revokedAt !== null) return false;
    const created = this.storeToken(next);
    previous.revokedAt = new Date();
    previous.revokeReason = 'ROTATED';
    previous.replacedById = created.id;
    return true;
  }

  async revokeFamily(familyId: string, reason: RevokeReason): Promise<void> {
    for (const token of this.tokens.values()) {
      if (token.familyId === familyId && token.revokedAt === null) {
        token.revokedAt = new Date();
        token.revokeReason = reason;
      }
    }
  }

  async revokeFamilyByTokenHash(
    tokenHash: Buffer,
    reason: RevokeReason,
  ): Promise<string | null> {
    const stored = this.tokens.get(tokenHash.toString('hex'));
    if (!stored) return null;
    await this.revokeFamily(stored.familyId, reason);
    return stored.userId;
  }

  async insertAuthEvent(event: AuthEventInput): Promise<void> {
    this.events.push(event);
  }

  private storeToken(token: NewRefreshToken): StoredToken {
    const stored: StoredToken = {
      id: randomUUID(),
      userId: token.userId,
      familyId: token.familyId,
      tokenHash: token.tokenHash.toString('hex'),
      idleExpiresAt: token.idleExpiresAt,
      absoluteExpiresAt: token.absoluteExpiresAt,
      revokedAt: null,
      revokeReason: null,
      replacedById: null,
    };
    this.tokens.set(stored.tokenHash, stored);
    return stored;
  }
}

function toRecord(stored: StoredToken): RefreshTokenRecord {
  return {
    id: stored.id,
    userId: stored.userId,
    familyId: stored.familyId,
    revokedAt: stored.revokedAt,
    revokeReason: stored.revokeReason,
    idleExpiresAt: stored.idleExpiresAt,
    absoluteExpiresAt: stored.absoluteExpiresAt,
  };
}
