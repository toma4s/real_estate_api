import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/common/auth/roles.js';
import {
  addUser,
  ASSIGNMENT_RULE_ID,
  ERNAKULAM_REGION_ID,
  forceStatus,
  KOCHI_ID,
  THIRUVANANTHAPURAM_ID,
  TVM_REGION_ID,
  validPropertyInput,
} from './support/domain-fixtures.js';
import { createTestHarness, TestHarness } from './support/test-app.js';

const API = '/api/v1';
const PASSWORD = 'correct horse battery staple';

let counter = 0;
function nextClientIp(): string {
  counter += 1;
  return `10.80.${Math.floor(counter / 250)}.${(counter % 250) + 1}`;
}

const details = {
  desiredMoveIn: '2027-02-01',
  monthlyIncome: '45000.50',
  incomeCurrency: 'INR',
  employmentType: 'EMPLOYED',
  employerName: 'Sample Employer',
};

const references = [
  {
    fullName: 'Sample Landlord',
    relationship: 'Former landlord',
    phone: '+91 98765 43210',
    email: null,
  },
];

describe('Tenant applications (e2e)', () => {
  let harness: TestHarness;
  let app: INestApplication;
  let owner: { id: string; token: string };
  let agent: { id: string; token: string };
  let otherAgent: { id: string; token: string };
  let tenant: { id: string; token: string };
  let secondTenant: { id: string; token: string };
  let admin: { id: string; token: string };
  let propertyId: string;
  let unpublishedPropertyId: string;
  let applicationId: string;
  let version = 1;

  beforeAll(async () => {
    harness = await createTestHarness({ inMemoryDomain: true });
    app = harness.app;
    const store = harness.domain!.store;
    store.cities.set(KOCHI_ID, {
      id: KOCHI_ID,
      name: 'Kochi',
      state: 'Kerala',
      countryCode: 'IN',
      regionId: ERNAKULAM_REGION_ID,
    });
    store.cities.set(THIRUVANANTHAPURAM_ID, {
      id: THIRUVANANTHAPURAM_ID,
      name: 'Thiruvananthapuram',
      state: 'Kerala',
      countryCode: 'IN',
      regionId: TVM_REGION_ID,
    });
    store.rule = {
      id: ASSIGNMENT_RULE_ID,
      version: 1,
      weights: { coverage: 0.35, workload: 0.35, type_fit: 0.15, fairness: 0.15 },
    };

    owner = await seedUser('owner.app@example.invalid', ['OWNER'], 'Sample Owner');
    agent = await seedUser('agent.app@example.invalid', ['AGENT'], 'Sample Agent');
    otherAgent = await seedUser('other.app@example.invalid', ['AGENT'], 'Other Agent');
    tenant = await seedUser('tenant.app@example.invalid', ['TENANT'], 'Sample Tenant');
    secondTenant = await seedUser('tenant2.app@example.invalid', ['TENANT'], 'Second Tenant');
    admin = await seedUser('admin.app@example.invalid', ['ADMIN'], 'Sample Admin');

    propertyId = await createProperty('Published Flat');
    unpublishedPropertyId = await createProperty('Draft Flat');
    forceStatus(store, propertyId, 'PUBLISHED');
    store.assignments.push({
      id: 'assignment-app-1',
      propertyId,
      agentUserId: agent.id,
      status: 'ACTIVE',
      mode: 'AUTO',
      decisionId: null,
      reason: null,
      startedAt: new Date(),
      endedAt: null,
      endedReason: null,
    });
  });

  afterAll(async () => {
    await harness.close();
  });

  async function seedUser(email: string, roles: Role[], fullName: string) {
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
    addUser(harness.domain!.store, id, fullName, roles);
    const login = await request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, token: login.body.accessToken as string };
  }

  async function createProperty(name: string): Promise<string> {
    const created = await request(app.getHttpServer())
      .post(`${API}/properties`)
      .set(as(owner))
      .send(validPropertyInput({ name }))
      .expect(201);
    return created.body.id as string;
  }

  function as(user: { token: string }) {
    return {
      Authorization: `Bearer ${user.token}`,
      'X-Forwarded-For': nextClientIp(),
    };
  }

  it('lets a tenant start a draft for a published property only', async () => {
    const refused = await request(app.getHttpServer())
      .post(`${API}/applications`)
      .set(as(tenant))
      .send({ propertyId: unpublishedPropertyId })
      .expect(409);
    expect(refused.body.code).toBe('PROPERTY_NOT_ACCEPTING_APPLICATIONS');

    const notATenant = await request(app.getHttpServer())
      .post(`${API}/applications`)
      .set(as(owner))
      .send({ propertyId })
      .expect(403);
    expect(notATenant.body.code).toBe('ROLE_NOT_ALLOWED');

    const created = await request(app.getHttpServer())
      .post(`${API}/applications`)
      .set(as(tenant))
      .send({ propertyId })
      .expect(201);
    applicationId = created.body.id;
    expect(created.body).toMatchObject({
      status: 'DRAFT',
      version: 1,
      tenantName: 'Sample Tenant',
      references: [],
      statusHistory: [],
    });
    expect(created.body.applicationCode).toMatch(/^APP-[0-9A-F]{10}$/);
  });

  it('allows only one active application per property and tenant', async () => {
    const again = await request(app.getHttpServer())
      .post(`${API}/applications`)
      .set(as(tenant))
      .send({ propertyId })
      .expect(409);
    expect(again.body.code).toBe('APPLICATION_ACTIVE');
  });

  it('keeps a draft visible to its tenant alone', async () => {
    await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(owner))
      .expect(404);
    await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(secondTenant))
      .expect(404);
    await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(admin))
      .expect(404);
    const mine = await request(app.getHttpServer())
      .get(`${API}/applications`)
      .set(as(tenant))
      .expect(200);
    expect(mine.body.map((item: { id: string }) => item.id)).toContain(applicationId);
  });

  it('validates the details and refuses a stale version', async () => {
    const badCurrency = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/details`)
      .set(as(tenant))
      .send({ version, ...details, incomeCurrency: 'rupees' })
      .expect(400);
    expect(badCurrency.body.code).toBe('VALIDATION_FAILED');

    const stale = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/details`)
      .set(as(tenant))
      .send({ version: 99, ...details })
      .expect(409);
    expect(stale.body.code).toBe('VERSION_CONFLICT');

    const saved = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/details`)
      .set(as(tenant))
      .send({ version, ...details })
      .expect(200);
    expect(saved.body).toMatchObject({
      monthlyIncome: '45000.50',
      incomeCurrency: 'INR',
      employmentType: 'EMPLOYED',
      version: 2,
    });
    version = saved.body.version;
  });

  it('needs at least one reference with a way to reach it', async () => {
    const unreachable = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/references`)
      .set(as(tenant))
      .send({
        version,
        items: [{ fullName: 'Sample Landlord', relationship: 'Former landlord' }],
      })
      .expect(400);
    expect(unreachable.body.errors[0].field).toBe('references[0]');

    const saved = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/references`)
      .set(as(tenant))
      .send({ version, items: references })
      .expect(200);
    expect(saved.body.references).toHaveLength(1);
    version = saved.body.version;
  });

  it('refuses to submit an incomplete application and names what is missing', async () => {
    const incomplete = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/details`)
      .set(as(tenant))
      .send({ version, ...details, employmentType: null })
      .expect(200);
    version = incomplete.body.version;

    const refused = await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/submit`)
      .set(as(tenant))
      .send({ version })
      .expect(422);
    expect(refused.body.code).toBe('APPLICATION_INCOMPLETE');
    expect(refused.body.errors.map((e: { field: string }) => e.field)).toEqual([
      'employmentType',
    ]);

    const complete = await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/details`)
      .set(as(tenant))
      .send({ version, ...details })
      .expect(200);
    version = complete.body.version;
  });

  it('submits the application to the property agent and records the history', async () => {
    const submitted = await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/submit`)
      .set(as(tenant))
      .send({ version })
      .expect(201);
    version = submitted.body.version;
    expect(submitted.body).toMatchObject({ status: 'SUBMITTED', agentUserId: agent.id });
    expect(submitted.body.submittedAt).not.toBeNull();
    expect(submitted.body.statusHistory).toMatchObject([
      { fromStatus: 'DRAFT', toStatus: 'SUBMITTED' },
    ]);

    await request(app.getHttpServer())
      .put(`${API}/applications/${applicationId}/details`)
      .set(as(tenant))
      .send({ version, ...details })
      .expect(409);
  });

  it('shows the application to the assigned agent, but not to the owner or another agent yet', async () => {
    await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(agent))
      .expect(200);
    await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(otherAgent))
      .expect(404);
    await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(owner))
      .expect(404);
    const ownerList = await request(app.getHttpServer())
      .get(`${API}/applications`)
      .set(as(owner))
      .expect(200);
    expect(ownerList.body).toEqual([]);
  });

  it('refuses a review from a different agent, and an owner decision before review', async () => {
    await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/review`)
      .set(as(otherAgent))
      .send({ version, recommendation: 'APPROVE' })
      .expect(404);

    const early = await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/decision`)
      .set(as(owner))
      .send({ version, decision: 'APPROVE' })
      .expect(404);
    expect(early.body.code).toBe('APPLICATION_NOT_FOUND');
  });

  it('records the agent review, which moves the application under review', async () => {
    const reviewed = await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/review`)
      .set(as(agent))
      .send({ version, recommendation: 'APPROVE', notes: 'Income covers the rent twice over.' })
      .expect(201);
    version = reviewed.body.version;
    expect(reviewed.body).toMatchObject({
      status: 'UNDER_REVIEW',
      agentRecommendation: 'APPROVE',
      agentRecommendationNotes: 'Income covers the rent twice over.',
      reviewerUserId: agent.id,
    });
    expect(reviewed.body.statusHistory.map((h: { toStatus: string }) => h.toStatus)).toEqual([
      'SUBMITTED',
      'UNDER_REVIEW',
    ]);
  });

  it('now shows the owner the reviewed application', async () => {
    const ownerView = await request(app.getHttpServer())
      .get(`${API}/applications/${applicationId}`)
      .set(as(owner))
      .expect(200);
    expect(ownerView.body.status).toBe('UNDER_REVIEW');
    const ownerList = await request(app.getHttpServer())
      .get(`${API}/applications?propertyId=${propertyId}&status=UNDER_REVIEW`)
      .set(as(owner))
      .expect(200);
    expect(ownerList.body).toHaveLength(1);
  });

  it('requires a reason to reject, then records the owner decision', async () => {
    const noReason = await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/decision`)
      .set(as(owner))
      .send({ version, decision: 'REJECT' })
      .expect(400);
    expect(noReason.body.errors[0].field).toBe('reason');

    const rejected = await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/decision`)
      .set(as(owner))
      .send({ version, decision: 'REJECT', reason: 'Another applicant was chosen.' })
      .expect(201);
    expect(rejected.body).toMatchObject({
      status: 'REJECTED',
      decisionRole: 'OWNER',
      decidedByUserId: owner.id,
      decisionReason: 'Another applicant was chosen.',
    });
    version = rejected.body.version;

    await request(app.getHttpServer())
      .post(`${API}/applications/${applicationId}/decision`)
      .set(as(owner))
      .send({ version, decision: 'APPROVE' })
      .expect(409);
  });

  it('lets a rejected applicant apply again, and approves a second application', async () => {
    const again = await request(app.getHttpServer())
      .post(`${API}/applications`)
      .set(as(tenant))
      .send({ propertyId })
      .expect(201);
    const id = again.body.id as string;
    let v = again.body.version as number;

    const filled = await request(app.getHttpServer())
      .put(`${API}/applications/${id}/details`)
      .set(as(tenant))
      .send({ version: v, ...details })
      .expect(200);
    v = filled.body.version;
    const withRefs = await request(app.getHttpServer())
      .put(`${API}/applications/${id}/references`)
      .set(as(tenant))
      .send({ version: v, items: references })
      .expect(200);
    v = withRefs.body.version;
    const submitted = await request(app.getHttpServer())
      .post(`${API}/applications/${id}/submit`)
      .set(as(tenant))
      .send({ version: v })
      .expect(201);
    v = submitted.body.version;
    const reviewed = await request(app.getHttpServer())
      .post(`${API}/applications/${id}/review`)
      .set(as(agent))
      .send({ version: v, recommendation: 'APPROVE' })
      .expect(201);
    v = reviewed.body.version;
    const approved = await request(app.getHttpServer())
      .post(`${API}/applications/${id}/decision`)
      .set(as(owner))
      .send({ version: v, decision: 'APPROVE' })
      .expect(201);
    expect(approved.body).toMatchObject({ status: 'APPROVED', decisionRole: 'OWNER' });
  });

  it('keeps each tenant to their own applications in the list', async () => {
    const second = await request(app.getHttpServer())
      .get(`${API}/applications`)
      .set(as(secondTenant))
      .expect(200);
    expect(second.body).toEqual([]);

    const adminList = await request(app.getHttpServer())
      .get(`${API}/applications`)
      .set(as(admin))
      .expect(200);
    expect(adminList.body.every((item: { status: string }) => item.status !== 'DRAFT')).toBe(true);
    expect(adminList.body.length).toBeGreaterThanOrEqual(2);
  });
});
