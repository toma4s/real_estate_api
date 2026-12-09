import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import type { AppConfigType } from '../src/config/app.config.js';
import { DatabaseService } from '../src/database/database.service.js';
import { PgAgentRepository } from '../src/modules/agents/infrastructure/pg-agent.repository.js';
import { AssignmentService } from '../src/modules/agents/services/assignment.service.js';
import { PgApplicationRepository } from '../src/modules/applications/infrastructure/pg-application.repository.js';
import { ApplicationsService } from '../src/modules/applications/services/applications.service.js';
import { PgPropertyRepository } from '../src/modules/properties/infrastructure/pg-property.repository.js';
import { PropertiesService } from '../src/modules/properties/services/properties.service.js';
import { actorFor, KOCHI_ID, validPropertyInput } from './support/domain-fixtures.js';

/**
 * Tenant applications against the real schema: the draft, the submission routing, the agent
 * review, the owner decision, the status history, and the partial unique index that allows one
 * active application per tenant and property. Skipped unless SMOKE_DATABASE_URL names a
 * disposable database.
 */
const url = process.env.SMOKE_DATABASE_URL;

describe.skipIf(!url)('Tenant applications against the real schema (smoke)', () => {
  let db: DatabaseService;
  let owner: string;
  let agent: string;
  let tenant: string;
  let propertyId: string;
  let applicationId: string;
  let apps: ApplicationsService;
  let properties: PropertiesService;

  const ownerActor = () => actorFor(owner, ['OWNER']);
  const agentActor = () => actorFor(agent, ['AGENT']);
  const tenantActor = () => actorFor(tenant, ['TENANT']);

  beforeAll(async () => {
    db = new DatabaseService({ databaseUrl: url } as AppConfigType);

    const createUser = async (email: string, name: string, role: string) => {
      const row = await db.pool.query<{ id: string }>(
        `INSERT INTO identity.users (email, password_hash, full_name, status, email_verified_at)
         VALUES ($1::citext, 'not-used-here', $2, 'ACTIVE', now()) RETURNING id`,
        [email, name],
      );
      await db.pool.query(
        `INSERT INTO identity.user_roles (user_id, role_code) VALUES ($1, $2)`,
        [row.rows[0]!.id, role],
      );
      return row.rows[0]!.id;
    };
    owner = await createUser('owner.smoke5@example.invalid', 'Smoke Owner 5', 'OWNER');
    agent = await createUser('agent.smoke5@example.invalid', 'Smoke Agent 5', 'AGENT');
    tenant = await createUser('tenant.smoke5@example.invalid', 'Smoke Tenant 5', 'TENANT');

    const agents = new PgAgentRepository(db);
    await agents.insertProfile(agent, '00000000-0000-0000-0000-000000000301', {
      availability: 'AVAILABLE',
      capacityProperties: 10,
      capacityTenants: 5,
      homeCityId: KOCHI_ID,
      specialties: [],
    });

    const propertyRepo = new PgPropertyRepository(db);
    properties = new PropertiesService(propertyRepo, new AssignmentService(agents, agents));
    apps = new ApplicationsService(new PgApplicationRepository(db), propertyRepo);
  }, 60_000);

  afterAll(async () => {
    await db?.onModuleDestroy();
  });

  it('opens a property for applications once it is published with an agent', async () => {
    const created = await properties.create(
      ownerActor(),
      validPropertyInput({ name: 'Smoke Flat 5' }) as Parameters<PropertiesService['create']>[1],
    );
    propertyId = created.id;
    expect(created.activeAgent?.userId).toBe(agent);

    // The publish flow needs a scanned cover photo, which the media smoke test covers. Here the
    // status is set directly so the application SQL can be exercised.
    await db.pool.query(
      `UPDATE property.properties SET status = 'PUBLISHED', published_at = now() WHERE id = $1`,
      [propertyId],
    );
  });

  it('runs a draft through details, references, and submission', async () => {
    const draft = await apps.create(tenantActor(), propertyId);
    applicationId = draft.id;
    expect(draft).toMatchObject({ status: 'DRAFT', version: 1 });

    const withDetails = await apps.updateDetails(tenantActor(), applicationId, {
      version: 1,
      details: {
        desiredMoveIn: '2027-03-01',
        monthlyIncome: '52000.00',
        incomeCurrency: 'INR',
        employmentType: 'SELF_EMPLOYED',
        employerName: 'Sample Consultancy',
      },
    });
    expect(withDetails).toMatchObject({ monthlyIncome: '52000.00', version: 2 });

    const withRefs = await apps.replaceReferences(tenantActor(), applicationId, {
      version: 2,
      items: [
        { fullName: 'Sample Reference', relationship: 'Colleague', phone: null, email: 'ref.smoke5@example.invalid' },
        { fullName: 'Sample Landlord', relationship: 'Former landlord', phone: '+91 98765 00000', email: null },
      ],
    });
    expect(withRefs.references.map((r) => r.sortOrder)).toEqual([0, 1]);
    expect(withRefs.references[0]!.email).toBe('ref.smoke5@example.invalid');

    const submitted = await apps.submit(tenantActor(), applicationId, 3);
    expect(submitted).toMatchObject({ status: 'SUBMITTED', agentUserId: agent });
    expect(submitted.submittedAt).not.toBeNull();
  });

  it('shows the submission to the agent only, and the owner after review', async () => {
    const agentList = await apps.list(agentActor(), { propertyId });
    expect(agentList.map((item) => item.id)).toContain(applicationId);

    const ownerEarly = await apps.list(ownerActor(), { propertyId });
    expect(ownerEarly).toEqual([]);
    await expect(apps.get(ownerActor(), applicationId)).rejects.toMatchObject({
      code: 'APPLICATION_NOT_FOUND',
    });
  });

  it('records the agent review and the owner rejection, with the history in order', async () => {
    const reviewed = await apps.review(agentActor(), applicationId, {
      version: 4,
      recommendation: 'APPROVE',
      notes: 'Income covers the rent comfortably.',
    });
    expect(reviewed).toMatchObject({
      status: 'UNDER_REVIEW',
      agentRecommendation: 'APPROVE',
      reviewerUserId: agent,
    });

    const ownerList = await apps.list(ownerActor(), { status: 'UNDER_REVIEW' });
    expect(ownerList.map((item) => item.id)).toContain(applicationId);

    const rejected = await apps.decide(ownerActor(), applicationId, {
      version: 5,
      decision: 'REJECT',
      reason: 'Another applicant was chosen.',
    });
    expect(rejected).toMatchObject({
      status: 'REJECTED',
      decisionRole: 'OWNER',
      decidedByUserId: owner,
      decisionReason: 'Another applicant was chosen.',
    });
    expect(rejected.statusHistory.map((h) => [h.fromStatus, h.toStatus])).toEqual([
      ['DRAFT', 'SUBMITTED'],
      ['SUBMITTED', 'UNDER_REVIEW'],
      ['UNDER_REVIEW', 'REJECTED'],
    ]);
  });

  it('refuses a stale version and a second decision', async () => {
    await expect(
      apps.decide(ownerActor(), applicationId, { version: 6, decision: 'APPROVE', reason: null }),
    ).rejects.toMatchObject({ code: 'INVALID_APPLICATION_STATE' });
  });

  it('lets a rejected applicant apply again, and blocks a second active application in the database', async () => {
    const again = await apps.create(tenantActor(), propertyId);
    expect(again.status).toBe('DRAFT');

    // Bypass the service check to prove the partial unique index is the final guard.
    const repo = new PgApplicationRepository(db);
    await expect(
      repo.createApplication({
        id: '00000000-0000-4000-8000-00000000ffff',
        code: 'APP-DUPLICATE5',
        propertyId,
        tenantUserId: tenant,
      }),
    ).rejects.toMatchObject({ code: '23505' });
  });
});
