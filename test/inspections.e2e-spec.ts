import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/common/auth/roles.js';
import {
  addUser,
  ASSIGNMENT_RULE_ID,
  ERNAKULAM_REGION_ID,
  KOCHI_ID,
  THIRUVANANTHAPURAM_ID,
  TVM_REGION_ID,
} from './support/domain-fixtures.js';
import { createTestHarness, TestHarness } from './support/test-app.js';

const API = '/api/v1';
const PASSWORD = 'correct horse battery staple';
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(128, 7),
]);
const INFECTED = Buffer.from(
  '\xff\xd8\xff\xe0EICAR-STANDARD-ANTIVIRUS-TEST-FILE',
  'latin1',
);
const AREAS = [
  'WALLS',
  'FLOORING',
  'DOORS',
  'WINDOWS',
  'ELECTRICAL',
  'PLUMBING',
  'APPLIANCES',
  'FURNITURE',
];

let counter = 0;
function nextClientIp(): string {
  counter += 1;
  return `10.70.${Math.floor(counter / 250)}.${(counter % 250) + 1}`;
}

function inFiveDays(): string {
  return new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();
}

describe('Property inspections (e2e)', () => {
  let harness: TestHarness;
  let app: INestApplication;
  let owner: { id: string; token: string };
  let agent: { id: string; token: string };
  let otherAgent: { id: string; token: string };
  let admin: { id: string; token: string };
  let propertyId: string;
  let inspectionId: string;
  let version = 1;
  let photoFileId: string;
  let infectedFileId: string;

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
      'owner.insp@example.invalid',
      ['OWNER'],
      'Sample Owner',
    );
    agent = await seedUser(
      'agent.insp@example.invalid',
      ['AGENT'],
      'Sample Agent',
    );
    otherAgent = await seedUser(
      'other.insp@example.invalid',
      ['AGENT'],
      'Other Agent',
    );
    admin = await seedUser(
      'admin.insp@example.invalid',
      ['ADMIN'],
      'Sample Admin',
    );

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
    await request(app.getHttpServer())
      .put(`${API}/agents/${otherAgent.id}/profile`)
      .set(as(admin))
      .send({
        organizationId: '00000000-0000-0000-0000-0000000000aa',
        homeCityId: THIRUVANANTHAPURAM_ID,
        capacityProperties: 10,
        capacityTenants: 5,
        specialties: [],
      })
      .expect(200);

    const created = await request(app.getHttpServer())
      .post(`${API}/properties`)
      .set(as(owner))
      .send({
        name: 'Inspection Test Flat',
        propertyType: 'APARTMENT',
        description: 'A flat that will be inspected before it is listed.',
        addressLine1: '7 Survey Road',
        cityId: KOCHI_ID,
        postalCode: '682011',
        latitude: 9.9816,
        longitude: 76.2999,
        bedrooms: 2,
        bathrooms: 1,
        areaValue: '900.00',
        areaUnit: 'SQFT',
        furnishedStatus: 'UNFURNISHED',
        rentAmount: '20000.00',
        securityDeposit: '40000.00',
        currency: 'INR',
        availableFrom: '2027-03-01',
        inspectionIntervalMonths: 6,
      })
      .expect(201);
    propertyId = created.body.id;
    expect(created.body.activeAgent).toEqual({
      userId: agent.id,
      fullName: 'Sample Agent',
    });

    const submitted = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/submit`)
      .set(as(owner))
      .send({ version: 1 })
      .expect(201);
    expect(submitted.body.status).toBe('INSPECTION_PENDING');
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

  it('lets only the assigned agent schedule an initial inspection, with every area unrated', async () => {
    const refused = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/inspections`)
      .set(as(otherAgent))
      .send({ type: 'INITIAL', scheduledFor: inFiveDays() })
      .expect(404);
    expect(refused.body.code).toBe('PROPERTY_NOT_FOUND');

    const scheduled = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/inspections`)
      .set(as(agent))
      .send({ type: 'INITIAL', scheduledFor: inFiveDays() })
      .expect(201);
    inspectionId = scheduled.body.id;
    expect(scheduled.body).toMatchObject({
      status: 'SCHEDULED',
      inspectionType: 'INITIAL',
      version: 1,
      overallScore: null,
    });
    expect(
      scheduled.body.items.map((item: { area: string }) => item.area),
    ).toEqual(AREAS);
    expect(
      scheduled.body.items.every(
        (item: { condition: unknown }) => item.condition === null,
      ),
    ).toBe(true);
  });

  it('refuses a second open inspection for the same property', async () => {
    const again = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/inspections`)
      .set(as(agent))
      .send({ type: 'INITIAL', scheduledFor: inFiveDays() })
      .expect(409);
    expect(again.body.code).toBe('INSPECTION_OPEN');
  });

  it('rejects a start with a stale version, then starts the inspection', async () => {
    await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/start`)
      .set(as(agent))
      .send({ version: 9 })
      .expect(409);
    const started = await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/start`)
      .set(as(agent))
      .send({ version: 1 })
      .expect(201);
    expect(started.body).toMatchObject({ status: 'IN_PROGRESS', version: 2 });
    version = started.body.version;
  });

  it('rates an area, and refuses an unknown condition or area', async () => {
    const rated = await request(app.getHttpServer())
      .put(`${API}/inspections/${inspectionId}/items/WALLS`)
      .set(as(agent))
      .send({ condition: 'GOOD', notes: 'Fresh paint' })
      .expect(200);
    expect(
      rated.body.items.find((i: { area: string }) => i.area === 'WALLS'),
    ).toMatchObject({ condition: 'GOOD', score: 100 });

    await request(app.getHttpServer())
      .put(`${API}/inspections/${inspectionId}/items/WALLS`)
      .set(as(agent))
      .send({ condition: 'SHINY' })
      .expect(400);
    await request(app.getHttpServer())
      .put(`${API}/inspections/${inspectionId}/items/ROOF`)
      .set(as(agent))
      .send({ condition: 'GOOD' })
      .expect(400);
  });

  it('refuses submission while areas are unrated, and lists each one', async () => {
    const response = await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/submit`)
      .set(as(agent))
      .send({ version })
      .expect(422);
    expect(response.body.code).toBe('INSPECTION_INCOMPLETE');
    expect(
      response.body.errors.map((e: { field: string }) => e.field),
    ).not.toContain('WALLS');
    expect(response.body.errors).toHaveLength(7);
  });

  it('accepts a photo for an area, scans it, and quarantines an infected one', async () => {
    const photo = await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/items/WALLS/photos`)
      .set(as(agent))
      .attach('file', JPEG, { filename: 'wall.jpg', contentType: 'image/jpeg' })
      .expect(201);
    photoFileId = photo.body.fileId;
    expect(photo.body).toMatchObject({
      area: 'WALLS',
      status: 'AVAILABLE',
      scanStatus: 'CLEAN',
    });

    const bad = await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/items/WALLS/photos`)
      .set(as(agent))
      .attach('file', INFECTED, {
        filename: 'bad.jpg',
        contentType: 'image/jpeg',
      })
      .expect(201);
    infectedFileId = bad.body.fileId;
    expect(bad.body.status).toBe('QUARANTINED');
  });

  it('serves a scanned photo to the owner, and refuses a quarantined one', async () => {
    const ok = await request(app.getHttpServer())
      .get(`${API}/inspection-photos/${photoFileId}`)
      .set(as(owner))
      .expect(200);
    expect(ok.headers['content-type']).toMatch(/image\/jpeg/);
    expect(Buffer.from(ok.body).equals(JPEG)).toBe(true);

    const blocked = await request(app.getHttpServer())
      .get(`${API}/inspection-photos/${infectedFileId}`)
      .set(as(owner))
      .expect(422);
    expect(blocked.body.code).toBe('FILE_NOT_AVAILABLE');
  });

  it('rates the remaining areas, then submits and scores the inspection', async () => {
    for (const area of AREAS.slice(1)) {
      await request(app.getHttpServer())
        .put(`${API}/inspections/${inspectionId}/items/${area}`)
        .set(as(agent))
        .send({ condition: area === 'DOORS' ? 'POOR' : 'GOOD' })
        .expect(200);
    }
    const submitted = await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/submit`)
      .set(as(agent))
      .send({ version })
      .expect(201);
    // Seven areas at 100 and one at 40: (700 + 40) / 8 = 92.5.
    expect(submitted.body).toMatchObject({
      status: 'SUBMITTED',
      overallScore: 92.5,
      scoreFormulaVersion: 1,
    });
    expect(submitted.body.submittedAt).toEqual(expect.any(String));
  });

  it('moves the property to ready for review once its initial inspection is submitted', async () => {
    const property = await request(app.getHttpServer())
      .get(`${API}/properties/${propertyId}`)
      .set(as(owner))
      .expect(200);
    expect(property.body.status).toBe('READY_FOR_REVIEW');
  });

  it('shows only scanned photos in the report, with every area', async () => {
    const report = await request(app.getHttpServer())
      .get(`${API}/inspections/${inspectionId}/report`)
      .set(as(owner))
      .expect(200);
    expect(report.body.areas).toHaveLength(8);
    const walls = report.body.areas.find(
      (a: { area: string }) => a.area === 'WALLS',
    );
    expect(walls.photos.map((p: { fileId: string }) => p.fileId)).toEqual([
      photoFileId,
    ]);
    expect(report.body.property.name).toBe('Inspection Test Flat');
  });

  it('records an amendment with the old and new values, and recalculates the score', async () => {
    await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/amendments`)
      .set(as(agent))
      .send({
        area: 'DOORS',
        condition: 'GOOD',
        reason: 'Door was re-hung after the inspection',
      })
      .expect(201);

    const after = await request(app.getHttpServer())
      .get(`${API}/inspections/${inspectionId}`)
      .set(as(owner))
      .expect(200);
    expect(after.body.overallScore).toBe(100);

    const amendments = await request(app.getHttpServer())
      .get(`${API}/inspections/${inspectionId}/amendments`)
      .set(as(owner))
      .expect(200);
    expect(amendments.body).toHaveLength(1);
    expect(amendments.body[0]).toMatchObject({
      itemArea: 'DOORS',
      oldValues: { condition: 'POOR', score: 40 },
      newValues: { condition: 'GOOD', score: 100 },
    });
  });

  it('refuses an amendment from someone who is not the inspector, and one without a reason', async () => {
    await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/amendments`)
      .set(as(otherAgent))
      .send({
        area: 'DOORS',
        condition: 'FAIR',
        reason: 'Not my inspection to change',
      })
      .expect(403);
    await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/amendments`)
      .set(as(agent))
      .send({ area: 'DOORS', condition: 'FAIR' })
      .expect(400);
  });

  it('keeps the agent out of other agents’ inspections, and off inspections they do not manage', async () => {
    await request(app.getHttpServer())
      .get(`${API}/inspections/${inspectionId}`)
      .set(as(otherAgent))
      .expect(404);
    await request(app.getHttpServer())
      .post(`${API}/inspections/${inspectionId}/start`)
      .set(as(admin))
      .send({ version })
      .expect(403);
  });

  it('cancels a routine inspection with a reason, and lists it as cancelled', async () => {
    const routine = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/inspections`)
      .set(as(agent))
      .send({ type: 'ROUTINE', scheduledFor: inFiveDays() })
      .expect(201);
    const cancelled = await request(app.getHttpServer())
      .post(`${API}/inspections/${routine.body.id}/cancel`)
      .set(as(agent))
      .send({ version: 1, reason: 'Tenant asked to move the visit' })
      .expect(201);
    expect(cancelled.body).toMatchObject({
      status: 'CANCELLED',
      cancelReason: 'Tenant asked to move the visit',
    });
  });

  it('does not report the property as overdue right after its inspection was submitted', async () => {
    const overdue = await request(app.getHttpServer())
      .get(`${API}/inspections/overdue`)
      .set(as(agent))
      .expect(200);
    expect(
      overdue.body.map((o: { propertyId: string }) => o.propertyId),
    ).not.toContain(propertyId);
  });

  it('shows the overdue list only to administrators and agents', async () => {
    await request(app.getHttpServer())
      .get(`${API}/inspections/overdue`)
      .set(as(owner))
      .expect(403);
    await request(app.getHttpServer())
      .get(`${API}/inspections/overdue`)
      .set(as(admin))
      .expect(200);
  });
});
