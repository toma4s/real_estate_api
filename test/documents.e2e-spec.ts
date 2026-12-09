import type { INestApplication } from '@nestjs/common';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Role } from '../src/common/auth/roles.js';
import { signDownloadLink } from '../src/modules/documents/domain/download-link.js';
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
const PDF = Buffer.from(
  '%PDF-1.7\n1 0 obj << /Type /Catalog >> endobj\n%%EOF',
  'latin1',
);
const INFECTED_PDF = Buffer.from(
  '%PDF-1.4\nEICAR-STANDARD-ANTIVIRUS-TEST-FILE',
  'latin1',
);

let counter = 0;
function nextClientIp(): string {
  counter += 1;
  return `10.60.${Math.floor(counter / 250)}.${(counter % 250) + 1}`;
}

function propertyBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Document Test Flat',
    propertyType: 'APARTMENT',
    description: 'A flat with the ownership and tax papers kept on file.',
    addressLine1: '4 Records Road',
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
    availableFrom: '2027-02-01',
    ...overrides,
  };
}

describe('Property documents (e2e)', () => {
  let harness: TestHarness;
  let app: INestApplication;
  let owner: { id: string; token: string };
  let agent: { id: string; token: string };
  let otherAgent: { id: string; token: string };
  let admin: { id: string; token: string };
  let propertyId: string;
  let availableFileId: string;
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
      'owner.docs@example.invalid',
      ['OWNER'],
      'Sample Owner',
    );
    agent = await seedUser(
      'agent.docs@example.invalid',
      ['AGENT'],
      'Sample Agent',
    );
    otherAgent = await seedUser(
      'other.agent.docs@example.invalid',
      ['AGENT'],
      'Other Agent',
    );
    admin = await seedUser(
      'admin.docs@example.invalid',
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
      .send(propertyBody())
      .expect(201);
    propertyId = created.body.id;
    expect(created.body.activeAgent).toEqual({
      userId: agent.id,
      fullName: 'Sample Agent',
    });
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

  it('lets the owner upload a PDF, which is checked and then available', async () => {
    const response = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/documents`)
      .set(as(owner))
      .field('category', 'OWNERSHIP_PROOF')
      .attach('file', PDF, {
        filename: 'sale-deed.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);

    availableFileId = response.body.id;
    expect(response.body).toMatchObject({
      status: 'AVAILABLE',
      scanStatus: 'CLEAN',
      mimeType: 'application/pdf',
      category: 'OWNERSHIP_PROOF',
    });
    expect(response.body).not.toHaveProperty('storageKey');
  });

  it('quarantines an infected document', async () => {
    const response = await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/documents`)
      .set(as(owner))
      .field('category', 'TAX')
      .attach('file', INFECTED_PDF, {
        filename: 'tax.pdf',
        contentType: 'application/pdf',
      })
      .expect(201);
    infectedFileId = response.body.id;
    expect(response.body).toMatchObject({
      status: 'QUARANTINED',
      scanStatus: 'INFECTED',
    });
  });

  it('refuses a file that is not a PDF, JPEG, or PNG, whatever its name says', async () => {
    await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/documents`)
      .set(as(owner))
      .field('category', 'INSURANCE')
      .attach('file', Buffer.from('<html>not a document</html>'), {
        filename: 'policy.pdf',
        contentType: 'application/pdf',
      })
      .expect(422);
  });

  it('refuses an unknown category', async () => {
    await request(app.getHttpServer())
      .post(`${API}/properties/${propertyId}/documents`)
      .set(as(owner))
      .field('category', 'RECEIPTS')
      .attach('file', PDF, {
        filename: 'x.pdf',
        contentType: 'application/pdf',
      })
      .expect(400);
  });

  it('lists documents for the owner and the assigned agent', async () => {
    const ownerList = await request(app.getHttpServer())
      .get(`${API}/properties/${propertyId}/documents`)
      .set(as(owner))
      .expect(200);
    expect(ownerList.body.map((d: { id: string }) => d.id)).toEqual(
      expect.arrayContaining([availableFileId, infectedFileId]),
    );

    const agentList = await request(app.getHttpServer())
      .get(`${API}/properties/${propertyId}/documents`)
      .set(as(agent))
      .expect(200);
    expect(agentList.body).toHaveLength(2);
  });

  it('hides documents from an agent with no assignment, and from administrators', async () => {
    await request(app.getHttpServer())
      .get(`${API}/properties/${propertyId}/documents`)
      .set(as(otherAgent))
      .expect(404);
    await request(app.getHttpServer())
      .get(`${API}/properties/${propertyId}/documents`)
      .set(as(admin))
      .expect(403);
  });

  it('issues a five-minute download link and audits it', async () => {
    const issued = await request(app.getHttpServer())
      .post(`${API}/documents/${availableFileId}/download-url`)
      .set(as(owner))
      .expect(201);

    const expiresInSeconds =
      (new Date(issued.body.expiresAt).getTime() - Date.now()) / 1000;
    expect(expiresInSeconds).toBeGreaterThan(240);
    expect(expiresInSeconds).toBeLessThanOrEqual(300);
    expect(harness.domain!.store.accessLog).toContainEqual({
      fileId: availableFileId,
      userId: owner.id,
      action: 'DOWNLOAD_URL_ISSUED',
    });

    const download = await request(app.getHttpServer())
      .get(issued.body.url)
      .expect(200);
    expect(download.headers['content-type']).toMatch(/application\/pdf/);
    expect(download.headers['content-disposition']).toMatch(
      /attachment; filename="sale-deed.pdf"/,
    );
    expect(download.headers['cache-control']).toMatch(/no-store/);
    expect(Buffer.from(download.body).equals(PDF)).toBe(true);
  });

  it('refuses a download link that was changed, and one that has expired', async () => {
    const issued = await request(app.getHttpServer())
      .post(`${API}/documents/${availableFileId}/download-url`)
      .set(as(owner))
      .expect(201);
    const token = new URL(`http://x${issued.body.url}`).searchParams.get(
      'token',
    ) as string;
    const [payload, signature] = token.split('.') as [string, string];
    const tampered = `${payload.slice(0, -2)}${payload.endsWith('A') ? 'B' : 'A'}${payload.slice(-1)}.${signature}`;
    await request(app.getHttpServer())
      .get(`/${API}/documents/content?token=${encodeURIComponent(tampered)}`)
      .expect(404);

    const secret = process.env.AUTH_HMAC_SECRET as string;
    const expired = signDownloadLink(
      {
        fileId: availableFileId,
        userId: owner.id,
        expiresAt: Math.floor(Date.now() / 1000) - 1,
      },
      secret,
    );
    await request(app.getHttpServer())
      .get(`/${API}/documents/content?token=${encodeURIComponent(expired)}`)
      .expect(404);
  });

  it('will not issue a download link for a quarantined document', async () => {
    const response = await request(app.getHttpServer())
      .post(`${API}/documents/${infectedFileId}/download-url`)
      .set(as(owner))
      .expect(422);
    expect(response.body.code).toBe('FILE_NOT_AVAILABLE');
  });

  it('keeps documents from people without access, including when they know the file ID', async () => {
    await request(app.getHttpServer())
      .post(`${API}/documents/${availableFileId}/download-url`)
      .set(as(otherAgent))
      .expect(404);
    await request(app.getHttpServer())
      .post(`${API}/documents/${availableFileId}/download-url`)
      .set(as(admin))
      .expect(403);
  });

  it('lets the assigned agent delete a document, which then disappears and is audited', async () => {
    await request(app.getHttpServer())
      .delete(`${API}/documents/${infectedFileId}`)
      .set(as(agent))
      .expect(204);

    const list = await request(app.getHttpServer())
      .get(`${API}/properties/${propertyId}/documents`)
      .set(as(owner))
      .expect(200);
    expect(list.body.map((d: { id: string }) => d.id)).not.toContain(
      infectedFileId,
    );
    expect(harness.domain!.store.accessLog).toContainEqual({
      fileId: infectedFileId,
      userId: agent.id,
      action: 'DELETED',
    });
  });
});
