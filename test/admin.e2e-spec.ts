import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/common/auth/roles.js';
import { createTestHarness, TestHarness } from './support/test-app.js';

const API = '/api/v1';
const PASSWORD = 'correct horse battery staple';
const NEW_PASSWORD = 'a fresh passphrase for invitees';

let counter = 0;
function nextClientIp(): string {
  counter += 1;
  return `10.50.${Math.floor(counter / 250)}.${(counter % 250) + 1}`;
}

describe('User management (e2e, PostgreSQL)', () => {
  let harness: TestHarness;
  let app: INestApplication;
  let admin: { id: string; token: string };
  let owner: { id: string; token: string };

  beforeAll(async () => {
    harness = await createTestHarness();
    app = harness.app;
    admin = await seedUser(
      'admin.um@example.invalid',
      ['ADMIN'],
      'Sample Admin',
    );
    owner = await seedUser(
      'owner.um@example.invalid',
      ['OWNER'],
      'Sample Owner',
    );
  }, 180_000);

  afterAll(async () => {
    await harness.close();
  }, 60_000);

  async function seedUser(
    email: string,
    roles: Role[],
    fullName: string,
  ): Promise<{ id: string; token: string }> {
    const hash = await bcrypt.hash(PASSWORD, 12);
    const inserted = await harness.sql.query<{ id: string }>(
      `INSERT INTO identity.users (email, password_hash, full_name, status, email_verified_at)
       VALUES ($1::citext, $2, $3, 'ACTIVE', now()) RETURNING id`,
      [email, hash, fullName],
    );
    const id = inserted.rows[0]!.id;
    for (const role of roles) {
      await harness.sql.query(
        `INSERT INTO identity.user_roles (user_id, role_code) VALUES ($1, $2)`,
        [id, role],
      );
    }
    return { id, token: await signIn(email, PASSWORD) };
  }

  async function signIn(email: string, password: string): Promise<string> {
    const login = await request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ email, password })
      .expect(200);
    return login.body.accessToken as string;
  }

  const as = (token: string) => ({
    Authorization: `Bearer ${token}`,
    'X-Forwarded-For': nextClientIp(),
  });

  it('refuses the user list to anyone who is not an administrator', async () => {
    await request(app.getHttpServer())
      .get(`${API}/admin/users`)
      .set(as(owner.token))
      .expect(403);
  });

  it('lists users for an administrator, with their roles and no password data', async () => {
    const response = await request(app.getHttpServer())
      .get(`${API}/admin/users`)
      .set(as(admin.token))
      .expect(200);
    const row = response.body.find((u: { id: string }) => u.id === owner.id);
    expect(row).toMatchObject({
      email: 'owner.um@example.invalid',
      roles: ['OWNER'],
      status: 'ACTIVE',
    });
    expect(row).not.toHaveProperty('passwordHash');
  });

  it('grants a role, shows it on the next request, and refuses a second grant', async () => {
    await request(app.getHttpServer())
      .post(`${API}/admin/users/${owner.id}/roles`)
      .set(as(admin.token))
      .send({ roleCode: 'AGENT' })
      .expect(204);

    const me = await request(app.getHttpServer())
      .get(`${API}/me`)
      .set(as(owner.token))
      .expect(200);
    expect(me.body.roles).toEqual(expect.arrayContaining(['OWNER', 'AGENT']));

    const again = await request(app.getHttpServer())
      .post(`${API}/admin/users/${owner.id}/roles`)
      .set(as(admin.token))
      .send({ roleCode: 'AGENT' })
      .expect(409);
    expect(again.body.code).toBe('ALREADY_EXISTS');
  });

  it('revokes a role, and says so when the role is not held', async () => {
    await request(app.getHttpServer())
      .delete(`${API}/admin/users/${owner.id}/roles/AGENT`)
      .set(as(admin.token))
      .expect(204);
    const me = await request(app.getHttpServer())
      .get(`${API}/me`)
      .set(as(owner.token))
      .expect(200);
    expect(me.body.roles).not.toContain('AGENT');

    const missing = await request(app.getHttpServer())
      .delete(`${API}/admin/users/${owner.id}/roles/AGENT`)
      .set(as(admin.token))
      .expect(404);
    expect(missing.body.code).toBe('ROLE_NOT_FOUND');
  });

  it('rejects an unknown role code', async () => {
    await request(app.getHttpServer())
      .post(`${API}/admin/users/${owner.id}/roles`)
      .set(as(admin.token))
      .send({ roleCode: 'SUPERUSER' })
      .expect(400);
    await request(app.getHttpServer())
      .delete(`${API}/admin/users/${owner.id}/roles/SUPERUSER`)
      .set(as(admin.token))
      .expect(400);
  });

  it('does not let an administrator remove their own administrator role or disable themselves', async () => {
    const self = await request(app.getHttpServer())
      .delete(`${API}/admin/users/${admin.id}/roles/ADMIN`)
      .set(as(admin.token))
      .expect(409);
    expect(self.body.code).toBe('SELF_ACTION_NOT_ALLOWED');

    await request(app.getHttpServer())
      .post(`${API}/admin/users/${admin.id}/status`)
      .set(as(admin.token))
      .send({ status: 'DISABLED' })
      .expect(409);
  });

  it('disables another administrator, who is then refused at once', async () => {
    const second = await seedUser(
      'second.admin.um@example.invalid',
      ['ADMIN'],
      'Second Admin',
    );

    await request(app.getHttpServer())
      .post(`${API}/admin/users/${second.id}/status`)
      .set(as(admin.token))
      .send({ status: 'DISABLED' })
      .expect(204);

    await request(app.getHttpServer())
      .get(`${API}/me`)
      .set(as(second.token))
      .expect(401);
    await request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ email: 'second.admin.um@example.invalid', password: PASSWORD })
      .expect(401);
  });

  it('invites a person by email, who then sets a password and signs in with the invited role', async () => {
    const invite = await request(app.getHttpServer())
      .post(`${API}/admin/invitations`)
      .set(as(admin.token))
      .send({ email: 'Invitee.UM@Example.invalid', roleCode: 'AGENT' })
      .expect(201);
    expect(invite.body).toMatchObject({
      invitationId: expect.any(String),
      expiresAt: expect.any(String),
    });

    const token = harness.mailer.lastToken('invite');
    await request(app.getHttpServer())
      .post(`${API}/auth/invitations/${token}/accept`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ fullName: 'New Agent', password: NEW_PASSWORD })
      .expect(204);

    const token2 = await signIn('invitee.um@example.invalid', NEW_PASSWORD);
    const me = await request(app.getHttpServer())
      .get(`${API}/me`)
      .set(as(token2))
      .expect(200);
    expect(me.body).toMatchObject({
      email: 'invitee.um@example.invalid',
      roles: ['AGENT'],
      fullName: 'New Agent',
    });
  });

  it('refuses an invitation link a second time', async () => {
    const token = harness.mailer.lastToken('invite');
    const again = await request(app.getHttpServer())
      .post(`${API}/auth/invitations/${token}/accept`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ fullName: 'Someone Else', password: NEW_PASSWORD })
      .expect(422);
    expect(again.body.code).toBe('TOKEN_INVALID');
  });

  it('refuses a made-up invitation token and a weak password on acceptance', async () => {
    await request(app.getHttpServer())
      .post(`${API}/auth/invitations/${'x'.repeat(43)}/accept`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ fullName: 'Nobody', password: NEW_PASSWORD })
      .expect(422);

    await request(app.getHttpServer())
      .post(`${API}/admin/invitations`)
      .set(as(admin.token))
      .send({ email: 'weak.password.um@example.invalid', roleCode: 'VENDOR' })
      .expect(201);
    await request(app.getHttpServer())
      .post(
        `${API}/auth/invitations/${harness.mailer.lastToken('invite')}/accept`,
      )
      .set('X-Forwarded-For', nextClientIp())
      .send({ fullName: 'Short Password', password: 'too short' })
      .expect(400);
  });

  it('refuses to invite an existing email, and refuses roles that are self-service', async () => {
    const existing = await request(app.getHttpServer())
      .post(`${API}/admin/invitations`)
      .set(as(admin.token))
      .send({ email: 'owner.um@example.invalid', roleCode: 'AGENT' })
      .expect(409);
    expect(existing.body.code).toBe('ALREADY_EXISTS');

    await request(app.getHttpServer())
      .post(`${API}/admin/invitations`)
      .set(as(admin.token))
      .send({ email: 'tenant.candidate@example.invalid', roleCode: 'TENANT' })
      .expect(400);
  });

  it('lists active organizations for an administrator, and refuses everyone else', async () => {
    const before = await request(app.getHttpServer())
      .get(`${API}/admin/organizations`)
      .set(as(admin.token))
      .expect(200);
    expect(before.body).toEqual([]);

    await harness.sql.query(
      `INSERT INTO identity.organizations (name, org_type, country_code) VALUES ('Sample Agency', 'AGENCY', 'IN')`,
    );
    const after = await request(app.getHttpServer())
      .get(`${API}/admin/organizations`)
      .set(as(admin.token))
      .expect(200);
    expect(after.body).toEqual([
      expect.objectContaining({ name: 'Sample Agency' }),
    ]);

    await request(app.getHttpServer())
      .get(`${API}/admin/organizations`)
      .set(as(owner.token))
      .expect(403);
  });

  it('returns not-found for an unknown user', async () => {
    await request(app.getHttpServer())
      .post(`${API}/admin/users/6f1d6f0e-3c4a-4b8e-9a1f-2d3c4b5a6f7e/status`)
      .set(as(admin.token))
      .send({ status: 'DISABLED' })
      .expect(404);
  });
});
