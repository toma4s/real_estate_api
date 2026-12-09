import { JwtService } from '@nestjs/jwt';
import bcrypt from 'bcryptjs';
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../../common/errors/app-error.js';
import { InMemoryAuthRepository } from '../../../../test/support/in-memory-auth.repository.js';
import { RecordingMailer } from '../../../../test/support/recording-mailer.js';
import { testAppConfig } from '../../../../test/support/test-config.js';
import { AuthService, RequestContext } from './auth.service.js';
import { PasswordService } from './password.service.js';
import { TokenService } from './token.service.js';

const PASSWORD = 'correct horse battery staple';
const ctx: RequestContext = {
  ipAddress: '203.0.113.7',
  userAgent: 'vitest',
  requestId: null,
};

let passwordHash: string;

describe('AuthService', () => {
  let repository: InMemoryAuthRepository;
  let mailer: RecordingMailer;
  let service: AuthService;
  let tokens: TokenService;
  let config: ReturnType<typeof testAppConfig>;

  beforeAll(async () => {
    passwordHash = await bcrypt.hash(PASSWORD, 12);
  });

  beforeEach(() => {
    config = testAppConfig();
    repository = new InMemoryAuthRepository();
    mailer = new RecordingMailer();
    tokens = new TokenService(config, new JwtService({}));
    service = new AuthService(
      repository,
      mailer,
      config,
      new PasswordService(),
      tokens,
    );
  });

  function activeUser(email = 'owner@example.invalid') {
    return repository.addUser({
      email,
      passwordHash,
      status: 'ACTIVE',
      roles: ['OWNER'],
    });
  }

  describe('registration and verification', () => {
    it('creates a pending account and emails a single-use verification link', async () => {
      await service.register(
        {
          email: 'new.owner@example.invalid',
          password: PASSWORD,
          fullName: 'New Owner',
          phone: null,
          role: 'OWNER',
        },
        ctx,
      );

      const user = await repository.findUserByEmail(
        'new.owner@example.invalid',
      );
      expect(user?.status).toBe('PENDING_VERIFICATION');
      expect(mailer.verifications).toHaveLength(1);

      await service.verifyEmail(mailer.lastToken('verify'));
      expect(
        (await repository.findUserByEmail('new.owner@example.invalid'))?.status,
      ).toBe('ACTIVE');
      await expect(
        service.verifyEmail(mailer.lastToken('verify')),
      ).rejects.toMatchObject({ code: 'TOKEN_INVALID' });
    });

    it('does not reveal an existing email: same return, no second email', async () => {
      activeUser('taken@example.invalid');
      await service.register(
        {
          email: 'taken@example.invalid',
          password: PASSWORD,
          fullName: 'Someone',
          phone: null,
          role: 'TENANT',
        },
        ctx,
      );
      expect(mailer.verifications).toHaveLength(0);
    });
  });

  describe('sign-in', () => {
    it('issues an access token bound to the session and a refresh token stored only as a hash', async () => {
      const user = activeUser();
      const session = await service.login(
        'owner@example.invalid',
        PASSWORD,
        ctx,
      );

      const claims = await tokens.verifyAccessToken(session.accessToken);
      expect(claims.userId).toBe(user.id);
      expect(claims.tokenVersion).toBe(user.tokenVersion);
      expect(session.user.capabilities).toContain('property:create');

      const stored = await repository.findRefreshTokenByHash(
        tokens.hashOpaqueToken(session.refreshToken),
      );
      expect(stored?.familyId).toBe(claims.sessionId);
      expect(repository.events.map((e) => e.eventType)).toContain(
        'LOGIN_SUCCESS',
      );
    });

    it('answers an unknown email and a wrong password with the same error, and records the failure', async () => {
      activeUser();
      await expect(
        service.login('ghost@example.invalid', PASSWORD, ctx),
      ).rejects.toMatchObject({
        status: 401,
        code: 'AUTH_INVALID_CREDENTIALS',
      });
      await expect(
        service.login('owner@example.invalid', 'a wrong passphrase here', ctx),
      ).rejects.toMatchObject({
        code: 'AUTH_INVALID_CREDENTIALS',
      });

      const failures = repository.events.filter(
        (e) => e.eventType === 'LOGIN_FAILURE',
      );
      expect(failures).toHaveLength(2);
      expect(failures[0].identifierHash).not.toBeNull();
      expect(failures[0].identifierHash?.toString('utf8')).not.toContain(
        'ghost',
      );
    });

    it('locks the account on the tenth consecutive failure and returns Retry-After', async () => {
      const user = activeUser();
      user.failedLoginCount = 9;

      const error = await service
        .login('owner@example.invalid', 'a wrong passphrase here', ctx)
        .catch((e) => e);
      expect(error).toBeInstanceOf(AppError);
      expect(error.code).toBe('ACCOUNT_LOCKED');
      expect(Number(error.headers['Retry-After'])).toBeGreaterThan(0);
      expect(repository.events.map((e) => e.eventType)).toContain('LOCKOUT');
    });

    it('refuses the correct password while locked, and accepts it once the lock has expired', async () => {
      const user = activeUser();
      user.lockedUntil = new Date(Date.now() + 60_000);

      await expect(
        service.login('owner@example.invalid', PASSWORD, ctx),
      ).rejects.toMatchObject({
        code: 'ACCOUNT_LOCKED',
      });

      user.lockedUntil = new Date(Date.now() - 1_000);
      await expect(
        service.login('owner@example.invalid', PASSWORD, ctx),
      ).resolves.toMatchObject({
        tokenType: 'Bearer',
      });
      expect(user.failedLoginCount).toBe(0);
    });

    it('requires a verified email before a correct password is accepted', async () => {
      repository.addUser({
        email: 'pending@example.invalid',
        passwordHash,
        status: 'PENDING_VERIFICATION',
      });
      await expect(
        service.login('pending@example.invalid', PASSWORD, ctx),
      ).rejects.toMatchObject({
        status: 403,
        code: 'EMAIL_NOT_VERIFIED',
      });
    });

    it('treats a disabled account like an unknown one', async () => {
      repository.addUser({
        email: 'disabled@example.invalid',
        passwordHash,
        status: 'DISABLED',
      });
      await expect(
        service.login('disabled@example.invalid', PASSWORD, ctx),
      ).rejects.toMatchObject({
        code: 'AUTH_INVALID_CREDENTIALS',
      });
    });
  });

  describe('refresh rotation and reuse detection', () => {
    it('rotates the refresh token on every use', async () => {
      activeUser();
      const first = await service.login('owner@example.invalid', PASSWORD, ctx);
      const second = await service.refresh(first.refreshToken, ctx);

      expect(second.refreshToken).not.toEqual(first.refreshToken);
      expect(
        (await tokens.verifyAccessToken(second.accessToken)).sessionId,
      ).toBe((await tokens.verifyAccessToken(first.accessToken)).sessionId);
    });

    it('revokes the whole family when a rotated token is presented again', async () => {
      activeUser();
      const first = await service.login('owner@example.invalid', PASSWORD, ctx);
      const second = await service.refresh(first.refreshToken, ctx);

      await expect(
        service.refresh(first.refreshToken, ctx),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await expect(
        service.refresh(second.refreshToken, ctx),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      expect(repository.events.map((e) => e.eventType)).toContain(
        'REFRESH_REUSE_DETECTED',
      );
    });

    it('ends the session when the account has been disabled', async () => {
      const user = activeUser();
      const session = await service.login(
        'owner@example.invalid',
        PASSWORD,
        ctx,
      );
      user.status = 'DISABLED';

      await expect(
        service.refresh(session.refreshToken, ctx),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    });

    it('rejects a missing refresh token', async () => {
      await expect(service.refresh(undefined, ctx)).rejects.toMatchObject({
        status: 401,
      });
    });
  });

  describe('logout', () => {
    it('revokes the session so its refresh token stops working', async () => {
      activeUser();
      const session = await service.login(
        'owner@example.invalid',
        PASSWORD,
        ctx,
      );
      await service.logout(session.refreshToken, ctx);
      await expect(
        service.refresh(session.refreshToken, ctx),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      expect(repository.events.map((e) => e.eventType)).toContain('LOGOUT');
    });

    it('does nothing for an unknown token', async () => {
      await expect(
        service.logout('not-a-real-token', ctx),
      ).resolves.toBeUndefined();
    });
  });

  describe('password reset', () => {
    it('sends no mail for an unknown email', async () => {
      await service.requestPasswordReset('nobody@example.invalid', ctx);
      expect(mailer.resets).toHaveLength(0);
    });

    it('changes the password, bumps the token version, and revokes every session', async () => {
      const user = activeUser();
      const session = await service.login(
        'owner@example.invalid',
        PASSWORD,
        ctx,
      );

      await service.requestPasswordReset('owner@example.invalid', ctx);
      await service.confirmPasswordReset(
        mailer.lastToken('reset'),
        'a new long passphrase',
        ctx,
      );

      expect(user.tokenVersion).toBe(1);
      expect(
        await bcrypt.compare('a new long passphrase', user.passwordHash),
      ).toBe(true);
      await expect(
        service.refresh(session.refreshToken, ctx),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
      await expect(
        service.confirmPasswordReset(
          mailer.lastToken('reset'),
          'another passphrase here',
          ctx,
        ),
      ).rejects.toMatchObject({
        code: 'TOKEN_INVALID',
      });
    });
  });

  describe('current user', () => {
    it('refuses a profile lookup for a disabled account', async () => {
      const user = activeUser();
      user.status = 'DISABLED';
      await expect(
        service.getCurrentUser({
          userId: user.id,
          roles: ['OWNER'],
          tokenVersion: 0,
          sessionId: 'x',
        }),
      ).rejects.toMatchObject({ code: 'AUTH_REQUIRED' });
    });
  });
});
