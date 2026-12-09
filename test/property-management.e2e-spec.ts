import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/common/auth/roles.js';
import {
  addUser,
  KOCHI_ID,
  ERNAKULAM_REGION_ID,
  THIRUVANANTHAPURAM_ID,
  TVM_REGION_ID,
  ASSIGNMENT_RULE_ID,
} from './support/domain-fixtures.js';
import { createTestHarness, TestHarness } from './support/test-app.js';

const API = '/api/v1';
const PASSWORD = 'correct horse battery staple';
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(128, 5),
]);
const EICAR = Buffer.from(
  '\xff\xd8\xff\xe0EICAR-STANDARD-ANTIVIRUS-TEST-FILE',
  'latin1',
);

let counter = 0;
/** Each scenario uses its own client address so rate-limit buckets never interfere. */
function nextClientIp(): string {
  counter += 1;
  return `10.40.${Math.floor(counter / 250)}.${(counter % 250) + 1}`;
}

function validBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Sea View Apartment',
    propertyType: 'APARTMENT',
    description: 'Two bedroom apartment with a balcony facing the backwaters.',
    addressLine1: '12 Marine Drive',
    cityId: KOCHI_ID,
    postalCode: '682011',
    latitude: 9.9816,
    longitude: 76.2999,
    bedrooms: 2,
    bathrooms: 2,
    areaValue: '1100.00',
    areaUnit: 'SQFT',
    furnishedStatus: 'SEMI_FURNISHED',
    rentAmount: '28000.00',
    securityDeposit: '56000.00',
    currency: 'INR',
    availableFrom: '2027-01-01',
    ...overrides,
  };
}

describe('Property management, media, and assignment (e2e)', () => {
  let harness: TestHarness;
  let app: INestApplication;
  let owner: { id: string; token: string };
  let otherOwner: { id: string; token: string };
  let agent: { id: string; token: string };
  let admin: { id: string; token: string };
  let kochiPropertyId: string;
  let kochiAssignmentId: string;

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
      weights: {
        coverage: 0.35,
        workload: 0.35,
        type_fit: 0.15,
        fairness: 0.15,
      },
    };

    owner = await seedUser(
      'owner.pm@example.invalid',
      ['OWNER'],
      'Sample Owner',
    );
    otherOwner = await seedUser(
      'other.pm@example.invalid',
      ['OWNER'],
      'Other Owner',
    );
    agent = await seedUser(
      'agent.pm@example.invalid',
      ['AGENT'],
      'Sample Agent',
    );
    admin = await seedUser(
      'admin.pm@example.invalid',
      ['ADMIN'],
      'Sample Admin',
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
    addUser(harness.domain!.store, id, fullName, roles);
    const login = await request(app.getHttpServer())
      .post(`${API}/auth/login`)
      .set('X-Forwarded-For', nextClientIp())
      .send({ email, password: PASSWORD })
      .expect(200);
    return { id, token: login.body.accessToken as string };
  }

  function as(user: { token: string }) {
    return {
      Authorization: `Bearer ${user.token}`,
      'X-Forwarded-For': nextClientIp(),
    };
  }

  describe('properties', () => {
    it('an admin provisions the agent profile, then an owner lists a property that is assigned automatically', async () => {
      await request(app.getHttpServer())
        .put(`${API}/agents/${agent.id}/profile`)
        .set(as(admin))
        .send({
          organizationId: '00000000-0000-0000-0000-0000000000aa',
          homeCityId: KOCHI_ID,
          capacityProperties: 10,
          capacityTenants: 5,
          specialties: [],
        })

        .expect(200);

      const created = await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(owner))
        .send(validBody())
        .expect(201);

      kochiPropertyId = created.body.id;
      expect(created.body).toMatchObject({
        status: 'DRAFT',
        version: 1,
        rentAmount: '28000.00',
        activeAgent: { userId: agent.id },
      });
      expect(created.body.propertyCode).toMatch(/^PRP-/);
    });

    it('rejects an invalid body with a field-level problem document', async () => {
      const response = await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(owner))
        .send(validBody({ rentAmount: 'twenty thousand' }))
        .expect(400);

      expect(response.headers['content-type']).toMatch(
        /application\/problem\+json/,
      );
      expect(response.body).toMatchObject({ code: 'VALIDATION_FAILED' });
      expect(response.body.errors).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ field: 'rentAmount' }),
        ]),
      );
    });

    it('refuses an unknown field, so clients cannot set server-owned values', async () => {
      await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(owner))
        .send(validBody({ status: 'PUBLISHED' }))
        .expect(400);
    });

    it('refuses creation by an agent', async () => {
      await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(agent))
        .send(validBody())
        .expect(403);
    });

    it('answers not-found to another owner, so the property’s existence is not revealed', async () => {
      const response = await request(app.getHttpServer())
        .get(`${API}/properties/${kochiPropertyId}`)
        .set(as(otherOwner))
        .expect(404);
      expect(response.body.code).toBe('PROPERTY_NOT_FOUND');
    });

    it('lists only the caller’s properties and filters by status', async () => {
      const list = await request(app.getHttpServer())
        .get(`${API}/properties?status=DRAFT`)
        .set(as(owner))
        .expect(200);
      expect(
        list.body.every(
          (p: { ownerUserId: string }) => p.ownerUserId === owner.id,
        ),
      ).toBe(true);
      expect(list.body.map((p: { id: string }) => p.id)).toContain(
        kochiPropertyId,
      );

      const others = await request(app.getHttpServer())
        .get(`${API}/properties`)
        .set(as(otherOwner))
        .expect(200);
      expect(others.body).toEqual([]);
    });

    it('uses the version to refuse a stale edit', async () => {
      await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}`)
        .set(as(owner))
        .send({ version: 1, rentAmount: '29000.00' })
        .expect(200);

      const stale = await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}`)
        .set(as(owner))
        .send({ version: 1, rentAmount: '30000.00' })
        .expect(409);
      expect(stale.body.code).toBe('VERSION_CONFLICT');
    });

    it('explains every missing requirement when submitting an incomplete draft', async () => {
      const draft = await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(owner))
        .send(
          validBody({
            description: 'Too short',
            latitude: null,
            longitude: null,
            name: 'Draft Only',
          }),
        )
        .expect(201);

      const response = await request(app.getHttpServer())
        .post(`${API}/properties/${draft.body.id}/submit`)
        .set(as(owner))
        .send({ version: 1 })
        .expect(422);

      expect(response.body.code).toBe('PROPERTY_INCOMPLETE');
      expect(
        response.body.errors.map((e: { field: string }) => e.field),
      ).toEqual(['description', 'latitude']);
    });

    it('submits a complete property for inspection, then locks its core details', async () => {
      const submitted = await request(app.getHttpServer())
        .post(`${API}/properties/${kochiPropertyId}/submit`)
        .set(as(owner))
        .send({ version: 2 })
        .expect(201);
      expect(submitted.body).toMatchObject({
        status: 'INSPECTION_PENDING',
        version: 3,
      });

      const locked = await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}`)
        .set(as(owner))
        .send({ version: 3, rentAmount: '1.00' })
        .expect(409);
      expect(locked.body.code).toBe('PROPERTY_NOT_EDITABLE');
    });

    it('lets the assigned agent change the description but not the rent', async () => {
      await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}`)
        .set(as(agent))
        .send({ version: 3, rentAmount: '1.00' })
        .expect(403);

      const edited = await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}`)
        .set(as(agent))
        .send({
          version: 3,
          description: 'Agent note: freshly painted and inspected.',
        })
        .expect(200);
      expect(edited.body.version).toBe(4);
    });

    it('refuses a transition the lifecycle does not allow, and says why', async () => {
      const response = await request(app.getHttpServer())
        .post(`${API}/properties/${kochiPropertyId}/publish`)
        .set(as(agent))
        .send({ version: 4 })
        .expect(409);
      expect(response.body).toMatchObject({
        code: 'PROPERTY_INVALID_TRANSITION',
      });
      expect(response.body.detail ?? response.body.title).toMatch(
        /INSPECTION_PENDING/,
      );
    });

    it('lists the cities a property can be placed in, for any signed-in user', async () => {
      const response = await request(app.getHttpServer())
        .get(`${API}/reference/cities`)
        .set(as(owner))
        .expect(200);
      expect(response.body.map((c: { name: string }) => c.name)).toEqual(
        expect.arrayContaining(['Kochi', 'Thiruvananthapuram']),
      );
      await request(app.getHttpServer())
        .get(`${API}/reference/cities`)
        .expect(401);
    });

    it('returns the status history in order', async () => {
      const history = await request(app.getHttpServer())
        .get(`${API}/properties/${kochiPropertyId}/status-history`)
        .set(as(owner))
        .expect(200);
      expect(history.body.map((h: { toStatus: string }) => h.toStatus)).toEqual(
        ['DRAFT', 'INSPECTION_PENDING'],
      );
    });
  });

  describe('media', () => {
    it('stores a clean image as AVAILABLE, and lets it become the cover', async () => {
      const upload = await request(app.getHttpServer())
        .post(`${API}/properties/${kochiPropertyId}/media`)
        .set(as(owner))
        .field('category', 'EXTERIOR')
        .attach('file', JPEG, {
          filename: 'front.jpg',
          contentType: 'image/jpeg',
        })
        .expect(201);

      expect(upload.body).toMatchObject({
        status: 'AVAILABLE',
        scanStatus: 'CLEAN',
        mimeType: 'image/jpeg',
        category: 'EXTERIOR',
      });

      const cover = await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}/media/${upload.body.id}`)
        .set(as(owner))
        .send({ isCover: true })
        .expect(200);
      expect(cover.body.isCover).toBe(true);
    });

    it('refuses a file that is not an image, even when it is named as one', async () => {
      const response = await request(app.getHttpServer())
        .post(`${API}/properties/${kochiPropertyId}/media`)
        .set(as(owner))
        .field('category', 'EXTERIOR')
        .attach('file', Buffer.from('<script>alert(1)</script>'), {
          filename: 'photo.jpg',
          contentType: 'image/jpeg',
        })
        .expect(422);
      expect(response.body.code).toBe('UNSUPPORTED_MEDIA_TYPE');
    });

    it('quarantines an infected image, which cannot become the cover', async () => {
      const upload = await request(app.getHttpServer())
        .post(`${API}/properties/${kochiPropertyId}/media`)
        .set(as(owner))
        .field('category', 'INTERIOR')
        .attach('file', EICAR, {
          filename: 'virus.jpg',
          contentType: 'image/jpeg',
        })
        .expect(201);
      expect(upload.body).toMatchObject({
        status: 'QUARANTINED',
        scanStatus: 'INFECTED',
      });

      await request(app.getHttpServer())
        .patch(`${API}/properties/${kochiPropertyId}/media/${upload.body.id}`)
        .set(as(owner))
        .send({ isCover: true })
        .expect(409);
    });

    it('requires a category', async () => {
      await request(app.getHttpServer())
        .post(`${API}/properties/${kochiPropertyId}/media`)
        .set(as(owner))
        .attach('file', JPEG, {
          filename: 'no-category.jpg',
          contentType: 'image/jpeg',
        })
        .expect(400);
    });
  });

  describe('assignment', () => {
    it('lets an administrator place a property with a reason, and shows the recorded decision', async () => {
      const second = await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(owner))
        .send(validBody({ name: 'Second Flat' }))
        .expect(201);

      const assigned = await request(app.getHttpServer())
        .post(`${API}/assignments`)
        .set(as(admin))
        .send({
          propertyId: second.body.id,
          agentUserId: agent.id,
          reason: 'Owner asked for this agent',
        })
        .expect(201);
      kochiAssignmentId = assigned.body.assignmentId;

      const decision = await request(app.getHttpServer())
        .get(`${API}/assignments/decisions/${assigned.body.decisionId}`)
        .set(as(admin))
        .expect(200);
      expect(decision.body).toMatchObject({
        mode: 'MANUAL',
        outcome: 'ASSIGNED',
        chosenAgentUserId: agent.id,
      });
    });

    it('refuses a manual assignment without a reason', async () => {
      await request(app.getHttpServer())
        .post(`${API}/assignments`)
        .set(as(admin))
        .send({ propertyId: kochiPropertyId, agentUserId: agent.id })
        .expect(400);
    });

    it('keeps a property with no covering agent in the unassigned queue, with the reason', async () => {
      const outside = await request(app.getHttpServer())
        .post(`${API}/properties`)
        .set(as(owner))
        .send(
          validBody({
            name: 'Trivandrum Villa',
            cityId: THIRUVANANTHAPURAM_ID,
            latitude: 8.5241,
            longitude: 76.9366,
          }),
        )
        .expect(201);

      const queue = await request(app.getHttpServer())
        .get(`${API}/assignments/unassigned`)
        .set(as(admin))
        .expect(200);
      const item = queue.body.find(
        (q: { propertyId: string }) => q.propertyId === outside.body.id,
      );
      expect(item).toMatchObject({ lastReason: 'NO_ELIGIBLE_AGENT' });
    });

    it('is closed to everyone but administrators', async () => {
      await request(app.getHttpServer())
        .get(`${API}/assignments/unassigned`)
        .set(as(agent))
        .expect(403);
    });

    it('ends an assignment once; a second end is refused', async () => {
      await request(app.getHttpServer())
        .post(`${API}/assignments/${kochiAssignmentId}/end`)
        .set(as(admin))
        .send({ reason: 'Agent covers a different territory now' })
        .expect(201);

      const again = await request(app.getHttpServer())
        .post(`${API}/assignments/${kochiAssignmentId}/end`)
        .set(as(admin))
        .send({ reason: 'Again' })
        .expect(409);
      expect(again.body.code).toBe('ASSIGNMENT_NOT_ACTIVE');
    });

    it('lets the agent set availability and capacity, and refuses to move their own coverage', async () => {
      await request(app.getHttpServer())
        .patch(`${API}/agents/${agent.id}`)
        .set(as(agent))
        .send({
          version: 1,
          availability: 'ON_LEAVE',
          capacityProperties: 4,
          specialties: ['APARTMENT', 'VILLA'],
        })
        .expect(200);

      const moved = await request(app.getHttpServer())
        .patch(`${API}/agents/${agent.id}`)
        .set(as(agent))
        .send({ version: 2, homeCityId: THIRUVANANTHAPURAM_ID })
        .expect(403);
      expect(moved.body.code).toBe('ROLE_NOT_ALLOWED');
    });

    it('treats a bad identifier as a bad request, not a server error', async () => {
      await request(app.getHttpServer())
        .get(`${API}/properties/not-a-uuid`)
        .set(as(owner))
        .expect(400);
    });
  });
});
