import { Inject, Injectable, Logger } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Actor } from '../../../common/auth/actor.js';
import type { Role, SelfServiceRole } from '../../../common/auth/roles.js';
import { AppError } from '../../../common/errors/app-error.js';
import { appConfig } from '../../../config/app.config.js';
import type { AppConfigType } from '../../../config/app.config.js';
import { AUTH_POLICY, AUTH_REPOSITORY, MAILER } from '../auth.constants.js';
import { capabilitiesFor } from '../capabilities.js';
import type {
  AuthEventInput,
  AuthEventType,
  AuthRepository,
  NewRefreshToken,
  UserRecord,
} from '../ports/auth.repository.js';
import type { Mailer } from '../ports/mailer.port.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

export interface RequestContext {
  ipAddress: string | null;
  userAgent: string | null;
  requestId: string | null;
}

export interface CurrentUserProfile {
  id: string;
  email: string;
  fullName: string;
  phone: string | null;
  roles: Role[];
  capabilities: string[];
}

export interface SessionResult {
  accessToken: string;
  tokenType: 'Bearer';
  expiresIn: number;
  /** Returned to the controller, which sets it as an HttpOnly cookie. Never sent in the body. */
  refreshToken: string;
  refreshTokenMaxAgeSeconds: number;
  user: CurrentUserProfile;
}

export interface RegisterInput {
  email: string;
  password: string;
  fullName: string;
  phone: string | null;
  role: SelfServiceRole;
}

const DAY_MS = 24 * 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @Inject(AUTH_REPOSITORY) private readonly repository: AuthRepository,
    @Inject(MAILER) private readonly mailer: Mailer,
    @Inject(appConfig.KEY) private readonly config: AppConfigType,
    private readonly passwords: PasswordService,
    private readonly tokens: TokenService,
  ) {}

  /**
   * Creates an unverified account and sends a verification link. The response does not
   * reveal whether the email was already registered (architecture 6.1).
   */
  async register(input: RegisterInput, ctx: RequestContext): Promise<void> {
    const passwordHash = await this.passwords.hash(input.password);
    const userId = await this.repository.createSelfServiceUser({
      email: input.email,
      passwordHash,
      fullName: input.fullName,
      phone: input.phone,
      role: input.role,
    });
    if (!userId) {
      // Email already in use. Do nothing visible, so the response cannot be used to probe accounts.
      return;
    }

    const token = this.tokens.createOpaqueToken();
    await this.repository.createOneTimeToken({
      userId,
      purpose: 'EMAIL_VERIFY',
      tokenHash: token.hash,
      expiresAt: new Date(
        Date.now() + AUTH_POLICY.emailVerificationHours * HOUR_MS,
      ),
      requestIp: ctx.ipAddress,
    });
    await this.mailer.sendEmailVerification({
      to: input.email,
      recipientName: input.fullName,
      link: `${this.config.frontendUrl}/verify-email?token=${encodeURIComponent(token.raw)}`,
    });
  }

  async verifyEmail(rawToken: string): Promise<void> {
    const consumed = await this.repository.consumeOneTimeToken(
      'EMAIL_VERIFY',
      this.tokens.hashOpaqueToken(rawToken),
    );
    if (!consumed) throw invalidTokenError();
    await this.repository.markEmailVerified(consumed.userId);
  }

  async login(
    email: string,
    password: string,
    ctx: RequestContext,
  ): Promise<SessionResult> {
    const user = await this.repository.findUserByEmail(email);

    if (!user) {
      await this.passwords.spendEquivalentTime(password);
      await this.audit(
        'LOGIN_FAILURE',
        null,
        ctx,
        this.tokens.hashIdentifier(email),
      );
      throw invalidCredentials();
    }

    if (isLocked(user, new Date())) {
      await this.audit('LOGIN_FAILURE', user.id, ctx, null);
      throw lockedError(user.lockedUntil as Date);
    }

    if (user.status === 'DISABLED' || user.status === 'ANONYMIZED') {
      await this.passwords.spendEquivalentTime(password);
      await this.audit('LOGIN_FAILURE', user.id, ctx, null);
      throw invalidCredentials();
    }

    const passwordMatches = await this.passwords.verify(
      password,
      user.passwordHash,
    );
    if (!passwordMatches) {
      const outcome = await this.repository.recordFailedLogin(
        user.id,
        AUTH_POLICY.lockAfterFailedAttempts,
        AUTH_POLICY.lockDurationMinutes,
      );
      await this.audit('LOGIN_FAILURE', user.id, ctx, null);
      if (outcome.lockedUntil) {
        await this.audit('LOCKOUT', user.id, ctx, null);
        throw lockedError(outcome.lockedUntil);
      }
      throw invalidCredentials();
    }

    if (user.status === 'PENDING_VERIFICATION') {
      await this.audit('LOGIN_FAILURE', user.id, ctx, null);
      throw new AppError(
        403,
        'EMAIL_NOT_VERIFIED',
        'Verify your email address before signing in.',
      );
    }

    await this.repository.recordSuccessfulLogin(user.id);
    await this.audit('LOGIN_SUCCESS', user.id, ctx, null);
    return this.startSession(user, ctx);
  }

  /**
   * Rotates the refresh token. Presenting a token that was already rotated means it was
   * copied or replayed, so the whole session family is revoked.
   */
  async refresh(
    rawRefreshToken: string | undefined,
    ctx: RequestContext,
  ): Promise<SessionResult> {
    if (!rawRefreshToken) throw sessionEndedError();

    const hash = this.tokens.hashOpaqueToken(rawRefreshToken);
    const current = await this.repository.findRefreshTokenByHash(hash);
    if (!current) throw sessionEndedError();

    if (current.revokedAt) {
      if (current.revokeReason === 'ROTATED') {
        await this.repository.revokeFamily(current.familyId, 'REUSE_DETECTED');
        await this.audit('REFRESH_REUSE_DETECTED', current.userId, ctx, null);
      }
      throw sessionEndedError();
    }

    const now = Date.now();
    if (
      current.idleExpiresAt.getTime() <= now ||
      current.absoluteExpiresAt.getTime() <= now
    ) {
      throw sessionEndedError();
    }

    const user = await this.repository.findUserById(current.userId);
    if (!user || user.status !== 'ACTIVE') {
      await this.repository.revokeFamily(current.familyId, 'ADMIN_DISABLE');
      throw sessionEndedError();
    }

    const next = this.tokens.createOpaqueToken();
    const nextRow = this.refreshRow(
      user.id,
      current.familyId,
      next.hash,
      current.absoluteExpiresAt,
      ctx,
    );
    const rotated = await this.repository.rotateRefreshToken(
      current.id,
      nextRow,
    );
    if (!rotated) {
      // Lost a race with a concurrent refresh that used the same token. Treat it as reuse.
      await this.repository.revokeFamily(current.familyId, 'REUSE_DETECTED');
      await this.audit('REFRESH_REUSE_DETECTED', user.id, ctx, null);
      throw sessionEndedError();
    }

    return this.buildSession(
      user,
      current.familyId,
      next.raw,
      nextRow.idleExpiresAt,
    );
  }

  async logout(
    rawRefreshToken: string | undefined,
    ctx: RequestContext,
  ): Promise<void> {
    if (!rawRefreshToken) return;
    const userId = await this.repository.revokeFamilyByTokenHash(
      this.tokens.hashOpaqueToken(rawRefreshToken),
      'LOGOUT',
    );
    if (userId) await this.audit('LOGOUT', userId, ctx, null);
  }

  /** Always resolves the same way, whether or not the account exists. */
  async requestPasswordReset(
    email: string,
    ctx: RequestContext,
  ): Promise<void> {
    const user = await this.repository.findUserByEmail(email);
    if (!user || user.status !== 'ACTIVE') return;

    const token = this.tokens.createOpaqueToken();
    await this.repository.createOneTimeToken({
      userId: user.id,
      purpose: 'PASSWORD_RESET',
      tokenHash: token.hash,
      expiresAt: new Date(
        Date.now() + AUTH_POLICY.passwordResetMinutes * MINUTE_MS,
      ),
      requestIp: ctx.ipAddress,
    });
    await this.audit('PASSWORD_RESET_REQUESTED', user.id, ctx, null);
    await this.mailer.sendPasswordReset({
      to: user.email,
      recipientName: user.fullName,
      link: `${this.config.frontendUrl}/password-reset/confirm?token=${encodeURIComponent(token.raw)}`,
    });
  }

  async confirmPasswordReset(
    rawToken: string,
    newPassword: string,
    ctx: RequestContext,
  ): Promise<void> {
    const consumed = await this.repository.consumeOneTimeToken(
      'PASSWORD_RESET',
      this.tokens.hashOpaqueToken(rawToken),
    );
    if (!consumed) throw invalidTokenError();

    const user = await this.repository.findUserById(consumed.userId);
    if (!user || user.status === 'DISABLED' || user.status === 'ANONYMIZED')
      throw invalidTokenError();

    const passwordHash = await this.passwords.hash(newPassword);
    await this.repository.resetPassword(
      user.id,
      passwordHash,
      eventFor('PASSWORD_CHANGED', user.id, ctx, null),
    );
  }

  async getCurrentUser(actor: Actor): Promise<CurrentUserProfile> {
    const user = await this.repository.findUserById(actor.userId);
    if (!user || user.status !== 'ACTIVE') throw sessionEndedError();
    return toProfile(user);
  }

  private async startSession(
    user: UserRecord,
    ctx: RequestContext,
  ): Promise<SessionResult> {
    const familyId = randomUUID();
    const token = this.tokens.createOpaqueToken();
    const absoluteExpiresAt = new Date(
      Date.now() + AUTH_POLICY.refreshAbsoluteDays * DAY_MS,
    );
    const row = this.refreshRow(
      user.id,
      familyId,
      token.hash,
      absoluteExpiresAt,
      ctx,
    );
    await this.repository.insertRefreshToken(row);
    return this.buildSession(user, familyId, token.raw, row.idleExpiresAt);
  }

  private refreshRow(
    userId: string,
    familyId: string,
    tokenHash: Buffer,
    absoluteExpiresAt: Date,
    ctx: RequestContext,
  ): NewRefreshToken {
    const idle = new Date(Date.now() + AUTH_POLICY.refreshIdleDays * DAY_MS);
    return {
      userId,
      familyId,
      tokenHash,
      idleExpiresAt:
        idle.getTime() < absoluteExpiresAt.getTime() ? idle : absoluteExpiresAt,
      absoluteExpiresAt,
      userAgent: ctx.userAgent?.slice(0, 256) ?? null,
      ipAddress: ctx.ipAddress,
    };
  }

  private async buildSession(
    user: UserRecord,
    sessionId: string,
    refreshToken: string,
    refreshExpiresAt: Date,
  ): Promise<SessionResult> {
    const access = await this.tokens.signAccessToken({
      userId: user.id,
      roles: user.roles,
      tokenVersion: user.tokenVersion,
      sessionId,
    });
    return {
      accessToken: access.token,
      tokenType: 'Bearer',
      expiresIn: access.expiresIn,
      refreshToken,
      refreshTokenMaxAgeSeconds: Math.max(
        0,
        Math.floor((refreshExpiresAt.getTime() - Date.now()) / 1000),
      ),
      user: toProfile(user),
    };
  }

  private async audit(
    eventType: AuthEventType,
    userId: string | null,
    ctx: RequestContext,
    identifierHash: Buffer | null,
  ): Promise<void> {
    try {
      await this.repository.insertAuthEvent(
        eventFor(eventType, userId, ctx, identifierHash),
      );
    } catch (error) {
      // An audit write failure must not turn a correct sign-in into an error, but it must be visible.
      this.logger.error(
        `Failed to record auth event ${eventType}: ${(error as Error).message}`,
      );
    }
  }
}

function eventFor(
  eventType: AuthEventType,
  userId: string | null,
  ctx: RequestContext,
  identifierHash: Buffer | null,
): AuthEventInput {
  return {
    userId,
    eventType,
    identifierHash,
    ipAddress: ctx.ipAddress,
    userAgent: ctx.userAgent?.slice(0, 512) ?? null,
    requestId: ctx.requestId,
  };
}

function isLocked(user: UserRecord, now: Date): boolean {
  return (
    user.lockedUntil !== null && user.lockedUntil.getTime() > now.getTime()
  );
}

export function toProfile(user: UserRecord): CurrentUserProfile {
  return {
    id: user.id,
    email: user.email,
    fullName: user.fullName,
    phone: user.phone,
    roles: user.roles,
    capabilities: capabilitiesFor(user.roles),
  };
}

function invalidCredentials(): AppError {
  return new AppError(
    401,
    'AUTH_INVALID_CREDENTIALS',
    'Email or password is incorrect.',
  );
}

function lockedError(until: Date): AppError {
  const seconds = Math.max(1, Math.ceil((until.getTime() - Date.now()) / 1000));
  return new AppError(
    403,
    'ACCOUNT_LOCKED',
    'The account is temporarily locked after too many failed attempts. Try again later.',
    [],
    { 'Retry-After': String(seconds) },
  );
}

function invalidTokenError(): AppError {
  return new AppError(
    422,
    'TOKEN_INVALID',
    'This link is invalid or has expired.',
  );
}

function sessionEndedError(): AppError {
  return new AppError(
    401,
    'AUTH_REQUIRED',
    'Your session has ended. Sign in again.',
  );
}
