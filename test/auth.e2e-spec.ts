import { Controller, Get, INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { CurrentActor, Roles } from '../src/common/auth/decorators.js';
import type { Actor } from '../src/common/auth/actor.js';
import {
  createTestHarness,
  TEST_ORIGIN,
  TestHarness,
} from './support/test-app.js';

const API = '/api/v1';
const PASSWORD = 'correct horse battery staple';
const WRONG_PASSWORD = 'wrong horse battery staple';

/** Role-guarded route that exists only in the test application, to exercise RBAC end to end. */
@Controller('rbac-probe')
class RbacProbeController {
  @Get('admin')
  @Roles('ADMIN')
  admin(@CurrentActor() actor: Actor) {
    return { userId: actor.userId };
  }
}

let counter = 0;
/** Each scenario uses its own client address, so rate-limit buckets never interfere between tests. */
function nextClientIp(): string {
  counter += 1;
  return `10.20.${Math.floor(counter / 250)}.${(counter % 250) + 1}`;
}

function refreshCookieFrom(
  setCookie: string[] | string | undefined,
): string | undefined {
  const list = Array.isArray(setCookie)
    ? setCookie
    : setCookie
      ? [setCookie]
      : [];
  const cookie = list.find((value) => value.startsWith('rt='));
  return cookie?.split(';')[0];
}

describe('Authentication (e2e, PostgreSQL)', () => {
  let harness: TestHarness;
  let app: INestApplication;

  beforeAll(async () => {
    harness = await createTestHarness({
      extraControllers: [RbacProbeController],
    });
    app = harness.app;
  }, 180_000);

  afterAll(async () => {
    await harness.close();
  }, 60_000);

  /** Registers, verifies, and returns the account's email. */
  async function registerAndVerify(
    role: 'OWNER' | 'TENANT',
    email: string,
    ip: string,
  ): Promise<void> {
    await request(app.getHttpServer())
      .post(`${API}/auth/register`)
      .set('X-Forwarded-For', ip)
      .send({ email, password: PASSWORD, fullName: 'Sample Person', role })
      .expect(202);
    await request(app.getHttpServer())
      .post(`${API}/auth/verify-email`)
      .set('X-Forwarded-For', ip)
      .send({ token: harness.mailer.lastToken('verify') })
      .expect(204);
  }

  /** Returns the request so callers can chain .expect(); awaiting a supertest Test sends it. */
  function signIn(email: string, ip: string, password = PASSWORD) {
    return request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', ip)
      .send({ email, password });
  }

  async function seedAdmin(email: string): Promise<void> {
    const hash = await bcrypt.hash(PASSWORD, 12);
    const inserted = await harness.sql.query<{ id: string }>(
      `INSERT INTO identity.users (email, password_hash, full_name, status, email_verified_at)
       VALUES ($1::citext, $2, 'Sample Admin', 'ACTIVE', now()) RETURNING id`,
      [email, hash],
    );
    await harness.sql.query(
      `INSERT INTO identity.user_roles (user_id, role_code) VALUES ($1, 'ADMIN')`,
      [inserted.rows[0].id],
    );
  }

  describe('registration and email verification', () => {
    it('accepts a registration, sends one verification email, and creates an unverified account', async () => {
      const ip = nextClientIp();
      const email = 'owner.registration@example.invalid';
      await request(app.getHttpServer())
        .post(`${API}/auth/register`)
        .set('X-Forwarded-For', ip)
        .send({
          email,
          password: PASSWORD,
          fullName: 'Sample Owner',
          role: 'OWNER',
        })
        .expect(202);

      const messages = harness.mailer.verifications.filter(
        (m) => m.to === email,
      );
      expect(messages).toHaveLength(1);
      expect(
        messages[0].link.startsWith(`${TEST_ORIGIN}/verify-email?token=`),
      ).toBe(true);
    });

    it('gives the same response for an email already in use, and sends no second email', async () => {
      const ip = nextClientIp();
      const email = 'owner.duplicate@example.invalid';
      await request(app.getHttpServer())
        .post(`${API}/auth/register`)
        .set('X-Forwarded-For', ip)
        .send({
          email,
          password: PASSWORD,
          fullName: 'Sample Owner',
          role: 'OWNER',
        })
        .expect(202);
      await request(app.getHttpServer())
        .post(`${API}/auth/register`)
        .set('X-Forwarded-For', ip)
        .send({
          email,
          password: 'another long passphrase',
          fullName: 'Someone Else',
          role: 'TENANT',
        })
        .expect(202);

      const sent = harness.mailer.verifications.filter((m) => m.to === email);
      expect(sent).toHaveLength(1);
    });

    it('rejects an invalid registration with field-level problems', async () => {
      const response = await request(app.getHttpServer())
        .post(`${API}/auth/register`)
        .set('X-Forwarded-For', nextClientIp())
        .send({
          email: 'not-an-email',
          password: 'short',
          fullName: 'X',
          role: 'ADMIN',
          unexpected: true,
        })
        .expect(400)
        .expect('Content-Type', /application\/problem\+json/);

      expect(response.body.code).toBe('VALIDATION_FAILED');
      const fields = (response.body.errors as { field: string }[]).map(
        (e) => e.field,
      );
      expect(fields).toEqual(
        expect.arrayContaining(['email', 'password', 'role']),
      );
    });

    it('verifies the email once; a reused link is rejected', async () => {
      const ip = nextClientIp();
      const email = 'tenant.verify@example.invalid';
      await request(app.getHttpServer())
        .post(`${API}/auth/register`)
        .set('X-Forwarded-For', ip)
        .send({
          email,
          password: PASSWORD,
          fullName: 'Sample Tenant',
          role: 'TENANT',
        })
        .expect(202);
      const token = harness.mailer.lastToken('verify');

      await request(app.getHttpServer())
        .post(`${API}/auth/verify-email`)
        .set('X-Forwarded-For', ip)
        .send({ token })
        .expect(204);
      const reused = await request(app.getHttpServer())
        .post(`${API}/auth/verify-email`)
        .set('X-Forwarded-For', ip)
        .send({ token })
        .expect(422);
      expect(reused.body.code).toBe('TOKEN_INVALID');
    });

    it('refuses sign-in until the email is verified, even with the correct password', async () => {
      const ip = nextClientIp();
      const email = 'pending.user@example.invalid';
      await request(app.getHttpServer())
        .post(`${API}/auth/register`)
        .set('X-Forwarded-For', ip)
        .send({
          email,
          password: PASSWORD,
          fullName: 'Pending User',
          role: 'OWNER',
        })
        .expect(202);

      const response = await signIn(email, ip).expect(403);
      expect(response.body.code).toBe('EMAIL_NOT_VERIFIED');
    });
  });

  describe('sign-in, session, and current user', () => {
    const email = 'owner.session@example.invalid';
    let ip: string;

    beforeAll(async () => {
      ip = nextClientIp();
      await registerAndVerify('OWNER', email, ip);
    });

    it('signs in, returns an access token in the body and the refresh token only in an HttpOnly cookie', async () => {
      const response = await signIn(email, ip).expect(200);

      expect(response.body.accessToken).toEqual(expect.any(String));
      expect(response.body.tokenType).toBe('Bearer');
      expect(response.body.expiresIn).toBe(900);
      expect(response.body.user.roles).toEqual(['OWNER']);
      expect(JSON.stringify(response.body)).not.toContain('refreshToken');

      const cookie = (
        response.headers['set-cookie'] as unknown as string[]
      ).find((c) => c.startsWith('rt='));
      expect(cookie).toBeDefined();
      expect(cookie).toContain('HttpOnly');
      expect(cookie).toContain('SameSite=Strict');
      expect(cookie).toContain('Path=/api/v1/auth');
    });

    it('returns the same generic error for an unknown email and for a wrong password', async () => {
      const unknown = await signIn(
        'nobody.here@example.invalid',
        nextClientIp(),
      ).expect(401);
      const wrong = await signIn(email, nextClientIp(), WRONG_PASSWORD).expect(
        401,
      );
      expect(unknown.body.code).toBe('AUTH_INVALID_CREDENTIALS');
      expect(wrong.body.code).toBe('AUTH_INVALID_CREDENTIALS');
      expect(unknown.body.title).toBe(wrong.body.title);
    });

    it('returns the signed-in user and capabilities from GET /me', async () => {
      const login = await signIn(email, ip).expect(200);
      const me = await request(app.getHttpServer())
        .get(`${API}/me`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(200);

      expect(me.body.email).toBe(email);
      expect(me.body.roles).toEqual(['OWNER']);
      expect(me.body.capabilities).toContain('property:create');
      expect(me.body).not.toHaveProperty('passwordHash');
    });

    it('rejects /me without a token with AUTH_REQUIRED in problem details', async () => {
      const response = await request(app.getHttpServer())
        .get(`${API}/me`)
        .set('X-Forwarded-For', nextClientIp())
        .expect(401)
        .expect('Content-Type', /application\/problem\+json/);
      expect(response.body.code).toBe('AUTH_REQUIRED');
      expect(response.body.traceId).toEqual(expect.any(String));
    });

    it('sends hardening headers and echoes a valid inbound request id', async () => {
      const response = await request(app.getHttpServer())
        .get(`${API}/me`)
        .set('X-Forwarded-For', nextClientIp())
        .set('X-Request-Id', '0f8fad5b-d9cb-469f-a165-70867728950e')
        .expect(401);

      expect(response.headers['x-content-type-options']).toBe('nosniff');
      expect(response.headers['x-request-id']).toBe(
        '0f8fad5b-d9cb-469f-a165-70867728950e',
      );
    });
  });

  describe('refresh rotation, reuse detection, and logout', () => {
    it('rotates the refresh token, rejects a replayed token, and revokes the whole session', async () => {
      const ip = nextClientIp();
      const email = 'tenant.rotation@example.invalid';
      await registerAndVerify('TENANT', email, ip);
      const login = await signIn(email, ip).expect(200);
      const first = refreshCookieFrom(
        login.headers['set-cookie'] as unknown as string[],
      );
      expect(first).toBeDefined();

      const rotated = await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', first as string)
        .expect(200);
      const second = refreshCookieFrom(
        rotated.headers['set-cookie'] as unknown as string[],
      );
      expect(second).toBeDefined();
      expect(second).not.toEqual(first);

      // Replaying the old token is treated as theft: the new session is revoked too.
      await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', first as string)
        .expect(401);
      await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', second as string)
        .expect(401);

      const reuse = await harness.sql.query(
        `SELECT 1 FROM identity.auth_events a JOIN identity.users u ON u.id = a.user_id
          WHERE u.email = $1::citext AND a.event_type = 'REFRESH_REUSE_DETECTED'`,
        [email],
      );
      expect(reuse.rowCount).toBeGreaterThan(0);
    });

    it('refuses refresh requests that lack the SPA header or an allowed origin', async () => {
      const ip = nextClientIp();
      const email = 'csrf.check@example.invalid';
      await registerAndVerify('OWNER', email, ip);
      const login = await signIn(email, ip).expect(200);
      const cookie = refreshCookieFrom(
        login.headers['set-cookie'] as unknown as string[],
      ) as string;

      const noHeader = await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', cookie)
        .expect(403);
      expect(noHeader.body.code).toBe('CSRF_CHECK_FAILED');

      await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', 'https://evil.example.invalid')
        .set('Cookie', cookie)
        .expect(403);
    });

    it('ends the session on logout, so the refresh token no longer works', async () => {
      const ip = nextClientIp();
      const email = 'owner.logout@example.invalid';
      await registerAndVerify('OWNER', email, ip);
      const login = await signIn(email, ip).expect(200);
      const cookie = refreshCookieFrom(
        login.headers['set-cookie'] as unknown as string[],
      ) as string;

      await request(app.getHttpServer())
        .post(`${API}/auth/logout`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', cookie)
        .expect(204);

      await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', cookie)
        .expect(401);
    });
  });

  describe('lockout and rate limiting', () => {
    it('locks the account after the tenth consecutive failure, then unlocks after the window', async () => {
      const ip = nextClientIp();
      const email = 'lockout.user@example.invalid';
      await registerAndVerify('OWNER', email, ip);

      // Nine failures so far. The next one reaches the threshold.
      await harness.sql.query(
        `UPDATE identity.users SET failed_login_count = 9 WHERE email = $1::citext`,
        [email],
      );
      const locking = await signIn(email, ip, WRONG_PASSWORD).expect(403);
      expect(locking.body.code).toBe('ACCOUNT_LOCKED');
      expect(Number(locking.headers['retry-after'])).toBeGreaterThan(0);

      // Even the correct password is refused while the lock holds.
      const during = await signIn(email, ip).expect(403);
      expect(during.body.code).toBe('ACCOUNT_LOCKED');

      // Expire the lock to simulate the passage of time.
      await harness.sql.query(
        `UPDATE identity.users SET locked_until = now() - interval '1 second' WHERE email = $1::citext`,
        [email],
      );
      await signIn(email, ip).expect(200);
      const counter = await harness.sql.query<{ failed_login_count: number }>(
        `SELECT failed_login_count FROM identity.users WHERE email = $1::citext`,
        [email],
      );
      expect(counter.rows[0].failed_login_count).toBe(0);
    });

    it('answers HTTP 429 with RATE_LIMITED after five sign-in attempts in a minute', async () => {
      const ip = nextClientIp();
      for (let attempt = 0; attempt < 5; attempt += 1) {
        await signIn('rate.limit@example.invalid', ip, WRONG_PASSWORD);
      }
      const limited = await signIn(
        'rate.limit@example.invalid',
        ip,
        WRONG_PASSWORD,
      ).expect(429);
      expect(limited.body.code).toBe('RATE_LIMITED');
    });
  });

  describe('password reset', () => {
    it('issues a reset link, changes the password, and revokes existing sessions', async () => {
      const ip = nextClientIp();
      const email = 'reset.flow@example.invalid';
      await registerAndVerify('TENANT', email, ip);
      const login = await signIn(email, ip).expect(200);
      const oldCookie = refreshCookieFrom(
        login.headers['set-cookie'] as unknown as string[],
      ) as string;
      const oldAccess = login.body.accessToken as string;

      await request(app.getHttpServer())
        .post(`${API}/auth/password-reset/request`)
        .set('X-Forwarded-For', ip)
        .send({ email })
        .expect(202);
      const token = harness.mailer.lastToken('reset');

      await request(app.getHttpServer())
        .post(`${API}/auth/password-reset/confirm`)
        .set('X-Forwarded-For', ip)
        .send({ token, newPassword: 'a brand new long passphrase' })
        .expect(204);

      await signIn(email, ip, PASSWORD).expect(401);
      await signIn(email, ip, 'a brand new long passphrase').expect(200);

      // The access token issued before the reset is no longer accepted.
      await request(app.getHttpServer())
        .get(`${API}/me`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${oldAccess}`)
        .expect(401);
      // The refresh token issued before the reset is revoked.
      await request(app.getHttpServer())
        .post(`${API}/auth/refresh`)
        .set('X-Forwarded-For', ip)
        .set('X-Requested-With', 'spa')
        .set('Origin', TEST_ORIGIN)
        .set('Cookie', oldCookie)
        .expect(401);
    });

    it('returns the same response for an unknown email and sends no mail', async () => {
      const before = harness.mailer.resets.length;
      await request(app.getHttpServer())
        .post(`${API}/auth/password-reset/request`)
        .set('X-Forwarded-For', nextClientIp())
        .send({ email: 'does.not.exist@example.invalid' })
        .expect(202);
      expect(harness.mailer.resets.length).toBe(before);
    });

    it('rejects a reset token that has already been used', async () => {
      const ip = nextClientIp();
      const email = 'reset.reuse@example.invalid';
      await registerAndVerify('OWNER', email, ip);
      await request(app.getHttpServer())
        .post(`${API}/auth/password-reset/request`)
        .set('X-Forwarded-For', ip)
        .send({ email })
        .expect(202);
      const token = harness.mailer.lastToken('reset');

      await request(app.getHttpServer())
        .post(`${API}/auth/password-reset/confirm`)
        .set('X-Forwarded-For', ip)
        .send({ token, newPassword: 'the first replacement passphrase' })
        .expect(204);
      const reused = await request(app.getHttpServer())
        .post(`${API}/auth/password-reset/confirm`)
        .set('X-Forwarded-For', ip)
        .send({ token, newPassword: 'the second replacement passphrase' })
        .expect(422);
      expect(reused.body.code).toBe('TOKEN_INVALID');
    });
  });

  describe('role-based access control', () => {
    it('allows an administrator and refuses an owner on a role-guarded route', async () => {
      const adminEmail = 'admin.probe@example.invalid';
      await seedAdmin(adminEmail);
      const adminLogin = await signIn(adminEmail, nextClientIp()).expect(200);
      const admin = await request(app.getHttpServer())
        .get(`${API}/rbac-probe/admin`)
        .set('X-Forwarded-For', nextClientIp())
        .set('Authorization', `Bearer ${adminLogin.body.accessToken}`)
        .expect(200);
      expect(admin.body.userId).toBe(adminLogin.body.user.id);

      const ownerIp = nextClientIp();
      const ownerEmail = 'owner.probe@example.invalid';
      await registerAndVerify('OWNER', ownerEmail, ownerIp);
      const ownerLogin = await signIn(ownerEmail, ownerIp).expect(200);
      const denied = await request(app.getHttpServer())
        .get(`${API}/rbac-probe/admin`)
        .set('X-Forwarded-For', ownerIp)
        .set('Authorization', `Bearer ${ownerLogin.body.accessToken}`)
        .expect(403);
      expect(denied.body.code).toBe('ROLE_NOT_ALLOWED');
    });

    it('refuses an access token once the account is disabled', async () => {
      const ip = nextClientIp();
      const email = 'disabled.later@example.invalid';
      await registerAndVerify('TENANT', email, ip);
      const login = await signIn(email, ip).expect(200);

      await harness.sql.query(
        `UPDATE identity.users SET status = 'DISABLED' WHERE email = $1::citext`,
        [email],
      );
      await request(app.getHttpServer())
        .get(`${API}/me`)
        .set('X-Forwarded-For', ip)
        .set('Authorization', `Bearer ${login.body.accessToken}`)
        .expect(401);
    });
  });
});
