import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfigType } from '../src/config/app.config.js';
import { DatabaseService } from '../src/database/database.service.js';
import { LocalObjectStorage } from '../src/common/storage/local-object-storage.js';
import { PgAgentRepository } from '../src/modules/agents/infrastructure/pg-agent.repository.js';
import { AssignmentService } from '../src/modules/agents/services/assignment.service.js';
import { PgMediaRepository } from '../src/modules/media/infrastructure/pg-media.repository.js';
import { PgDocumentRepository } from '../src/modules/documents/infrastructure/pg-document.repository.js';
import { DocumentsService } from '../src/modules/documents/services/documents.service.js';
import { MediaService } from '../src/modules/media/services/media.service.js';
import { PgPropertyRepository } from '../src/modules/properties/infrastructure/pg-property.repository.js';
import { PropertiesService } from '../src/modules/properties/services/properties.service.js';
import {
  actorFor,
  KOCHI_ID,
  THIRUVANANTHAPURAM_ID,
} from './support/domain-fixtures.js';
import { FakeScanner } from './support/in-memory-media.repository.js';

/**
 * Runs the real SQL adapters against a PostgreSQL database that has database/schema.sql
 * loaded. It is skipped unless SMOKE_DATABASE_URL is set, because it writes rows. Point it
 * only at a disposable database.
 */
const url = process.env.SMOKE_DATABASE_URL;

describe.skipIf(!url)(
  'PostgreSQL adapters against the real schema (smoke)',
  () => {
    let db: DatabaseService;
    let storageRoot: string;
    let owner: string;
    let agent: string;
    let admin: string;
    let organizationId: string;
    let propertyId: string;
    let propertyVersion = 1;
    let propertiesSvc: PropertiesService;
    let assignments: AssignmentService;
    let media: MediaService;
    let agents: PgAgentRepository;
    let mediaId: string;
    let assignmentId: string;

    const JPEG = Buffer.concat([
      Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
      Buffer.alloc(256, 9),
    ]);
    const ownerActor = () => actorFor(owner, ['OWNER']);
    const agentActor = () => actorFor(agent, ['AGENT']);
    const adminActor = () => actorFor(admin, ['ADMIN']);

    beforeAll(async () => {
      db = new DatabaseService({ databaseUrl: url } as AppConfigType);
      storageRoot = await mkdtemp(join(tmpdir(), 'rplmp-smoke-'));

      const org = await db.pool.query<{ id: string }>(
        `INSERT INTO identity.organizations (name, org_type, country_code) VALUES ('Smoke Agency', 'AGENCY', 'IN') RETURNING id`,
      );
      organizationId = org.rows[0]!.id;

      const createUser = async (email: string, name: string, role: string) => {
        const row = await db.pool.query<{ id: string }>(
          `INSERT INTO identity.users (email, password_hash, full_name, status, email_verified_at)
         VALUES ($1::citext, 'not-used-here', $2, 'ACTIVE', now()) RETURNING id`,
          [email, name],
        );
        const id = row.rows[0]!.id;
        await db.pool.query(
          `INSERT INTO identity.user_roles (user_id, role_code) VALUES ($1, $2)`,
          [id, role],
        );
        return id;
      };
      owner = await createUser(
        'owner.smoke@example.invalid',
        'Smoke Owner',
        'OWNER',
      );
      agent = await createUser(
        'agent.smoke@example.invalid',
        'Smoke Agent',
        'AGENT',
      );
      admin = await createUser(
        'admin.smoke@example.invalid',
        'Smoke Admin',
        'ADMIN',
      );

      agents = new PgAgentRepository(db);
      await agents.insertProfile(agent, organizationId, {
        availability: 'AVAILABLE',
        capacityProperties: 5,
        capacityTenants: 5,
        homeCityId: KOCHI_ID,
        specialties: [],
      });

      const properties = new PgPropertyRepository(db);
      assignments = new AssignmentService(agents, agents);
      propertiesSvc = new PropertiesService(properties, assignments);
      media = new MediaService(
        new PgMediaRepository(db),
        new LocalObjectStorage(storageRoot),
        new FakeScanner(),
        propertiesSvc,
      );
    }, 60_000);

    afterAll(async () => {
      await db?.onModuleDestroy();
      if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
    });

    function draftInput(overrides: Record<string, unknown> = {}) {
      return {
        name: 'Smoke Flat',
        propertyType: 'APARTMENT',
        description:
          'A smoke test property with a description long enough to submit.',
        addressLine1: '1 Smoke Street',
        addressLine2: null,
        locality: 'Smoke Locality',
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
        inspectionIntervalMonths: 6,
        ...overrides,
      } as Parameters<PropertiesService['create']>[1];
    }

    it('creates a property, stores coordinates as numeric columns, and assigns the agent', async () => {
      const created = await propertiesSvc.create(ownerActor(), draftInput());
      propertyId = created.id;

      expect(created).toMatchObject({
        status: 'DRAFT',
        version: 1,
        rentAmount: '28000.00',
        securityDeposit: '56000.00',
        areaValue: '1100.00',
        availableFrom: '2027-01-01',
        latitude: 9.9816,
        longitude: 76.2999,
        activeAgent: { userId: agent },
      });
      expect(created.propertyCode).toMatch(/^PRP-[0-9A-F]{10}$/);
    });

    it('lists the property for its owner and for its assigned agent, but not for another owner', async () => {
      const mine = await propertiesSvc.list(ownerActor(), {
        limit: 25,
        offset: 0,
      });
      expect(mine.map((p) => p.id)).toContain(propertyId);

      const assigned = await propertiesSvc.list(agentActor(), {
        limit: 25,
        offset: 0,
      });
      expect(assigned.map((p) => p.id)).toContain(propertyId);

      const stranger = actorFor('00000000-0000-0000-0000-00000000dead', [
        'OWNER',
      ]);
      await expect(
        propertiesSvc.get(stranger, propertyId),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('applies an edit with the version check and refuses a stale version', async () => {
      const updated = await propertiesSvc.update(ownerActor(), propertyId, {
        version: 1,
        rentAmount: '29000.00',
      });
      expect(updated).toMatchObject({ version: 2, rentAmount: '29000.00' });
      propertyVersion = updated.version;

      await expect(
        propertiesSvc.update(ownerActor(), propertyId, {
          version: 1,
          rentAmount: '1.00',
        }),
      ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    });

    it('submits for inspection, deactivates, reactivates, and records each step in the history', async () => {
      const submitted = await propertiesSvc.submit(
        ownerActor(),
        propertyId,
        propertyVersion,
      );
      expect(submitted.status).toBe('INSPECTION_PENDING');
      propertyVersion = submitted.version;

      const inactive = await propertiesSvc.deactivate(
        ownerActor(),
        propertyId,
        propertyVersion,
        'Smoke test pause',
      );
      expect(inactive).toMatchObject({
        status: 'INACTIVE',
        previousStatus: 'INSPECTION_PENDING',
      });
      propertyVersion = inactive.version;

      const back = await propertiesSvc.reactivate(
        ownerActor(),
        propertyId,
        propertyVersion,
      );
      expect(back.status).toBe('INSPECTION_PENDING');
      propertyVersion = back.version;

      const history = await propertiesSvc.statusHistory(
        ownerActor(),
        propertyId,
      );
      expect(history.map((h) => h.toStatus)).toEqual([
        'DRAFT',
        'INSPECTION_PENDING',
        'INACTIVE',
        'INSPECTION_PENDING',
      ]);
    });

    it('uploads an image, scans it, and makes it the cover through the SQL adapter', async () => {
      const first = await media.upload(
        ownerActor(),
        propertyId,
        { buffer: JPEG, originalname: 'a.jpg', size: JPEG.length },
        { category: 'EXTERIOR', roomLabel: null },
      );
      const second = await media.upload(
        ownerActor(),
        propertyId,
        { buffer: JPEG, originalname: 'b.jpg', size: JPEG.length },
        { category: 'INTERIOR', roomLabel: 'Hall' },
      );
      expect(first).toMatchObject({ status: 'AVAILABLE', scanStatus: 'CLEAN' });
      expect(second.roomLabel).toBe('Hall');

      await media.update(ownerActor(), propertyId, first.id, { isCover: true });
      await media.update(ownerActor(), propertyId, second.id, {
        isCover: true,
      });
      const list = await media.list(ownerActor(), propertyId);
      expect(list.filter((m) => m.isCover).map((m) => m.id)).toEqual([
        second.id,
      ]);
      mediaId = first.id;
    });

    it('removes a media item from the gallery (soft delete) and keeps the rest', async () => {
      await media.remove(ownerActor(), propertyId, mediaId);
      const list = await media.list(ownerActor(), propertyId);
      expect(list.map((m) => m.id)).not.toContain(mediaId);
      expect(list).toHaveLength(1);
    });

    it('publishes through the assigned agent once the property is READY_FOR_REVIEW and has a cover', async () => {
      // The inspection module (Sprint 3) normally does this step. It is set directly here.
      await db.pool.query(
        `UPDATE property.properties SET status = 'READY_FOR_REVIEW', previous_status = NULL, version = version + 1
        WHERE id = $1`,
        [propertyId],
      );
      const current = await propertiesSvc.get(adminActor(), propertyId);
      const published = await propertiesSvc.publish(
        agentActor(),
        propertyId,
        current.version,
      );
      expect(published).toMatchObject({ status: 'PUBLISHED' });
      expect(published.publishedAt).not.toBeNull();
    });

    it('places a property in a city with no covering agent in the unassigned queue, with the reason', async () => {
      const outside = await propertiesSvc.create(
        ownerActor(),
        draftInput({
          name: 'Trivandrum Smoke',
          cityId: THIRUVANANTHAPURAM_ID,
          latitude: 8.5241,
          longitude: 76.9366,
        }),
      );
      expect(outside.activeAgent).toBeNull();

      const queue = await assignments.listUnassigned();
      const item = queue.find((q) => q.propertyId === outside.id);
      expect(item).toMatchObject({ lastReason: 'NO_ELIGIBLE_AGENT' });
      const decision = await assignments.getDecision(item!.lastDecisionId!);
      expect(decision).toMatchObject({ outcome: 'UNASSIGNED', mode: 'AUTO' });
    });

    it('assigns manually with a reason, ends the assignment, and refuses to end it twice', async () => {
      const outside = await propertiesSvc.create(
        ownerActor(),
        draftInput({
          name: 'Second Smoke',
          cityId: THIRUVANANTHAPURAM_ID,
          latitude: 8.5241,
          longitude: 76.9366,
        }),
      );
      const manual = await assignments.assignManually({
        propertyId: outside.id,
        agentUserId: agent,
        reason: 'Smoke test manual override',
        actorUserId: admin,
      });
      assignmentId = manual.assignmentId;

      const ended = await assignments.endAssignment({
        assignmentId,
        reason: 'Smoke test end',
        actorUserId: admin,
      });
      expect(ended.status).toBe('ENDED');
      await expect(
        assignments.endAssignment({
          assignmentId,
          reason: 'Again',
          actorUserId: admin,
        }),
      ).rejects.toMatchObject({ code: 'ASSIGNMENT_NOT_ACTIVE' });
    });

    it('updates an agent profile under a version check through the SQL adapter', async () => {
      const before = await agents.findProfile(agent);
      const updated = await agents.updateProfile(
        agent,
        {
          availability: 'AVAILABLE',
          capacityProperties: 7,
          capacityTenants: 5,
          homeCityId: KOCHI_ID,
          specialties: ['APARTMENT', 'VILLA'],
        },
        before!.version,
      );
      expect(updated).toMatchObject({
        capacityProperties: 7,
        specialties: ['APARTMENT', 'VILLA'],
        version: before!.version + 1,
      });
      expect(
        await agents.updateProfile(
          agent,
          {
            availability: 'AVAILABLE',
            capacityProperties: 1,
            capacityTenants: 1,
            homeCityId: KOCHI_ID,
            specialties: [],
          },
          before!.version,
        ),
      ).toBeNull();
    });

    it('deletes a draft and hides it afterwards', async () => {
      const draft = await propertiesSvc.create(
        ownerActor(),
        draftInput({ name: 'Draft To Delete' }),
      );
      await propertiesSvc.deleteDraft(ownerActor(), draft.id, draft.version);
      await expect(
        propertiesSvc.get(ownerActor(), draft.id),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('stores a property document through the SQL adapter and writes the audit trail', async () => {
      const documents = new DocumentsService(
        new PgDocumentRepository(db),
        new LocalObjectStorage(storageRoot),
        new FakeScanner(),
        {
          auth: { hmacSecret: 'smoke-test-secret-0123456789abcdef' },
        } as AppConfigType,
        propertiesSvc,
      );
      const pdf = Buffer.from('%PDF-1.4\n%smoke\n%%EOF', 'latin1');
      const doc = await documents.upload(
        ownerActor(),
        propertyId,
        { buffer: pdf, originalname: 'deed.pdf', size: pdf.length },
        'OWNERSHIP_PROOF',
      );
      expect(doc).toMatchObject({
        status: 'AVAILABLE',
        scanStatus: 'CLEAN',
        mimeType: 'application/pdf',
      });

      const link = await documents.issueDownloadLink(ownerActor(), doc.id);
      const token = new URL('http://x' + link.url).searchParams.get(
        'token',
      ) as string;
      const file = await documents.content(token);
      expect(file.body.equals(pdf)).toBe(true);

      const audit = await db.pool.query<{ action: string }>(
        'SELECT action FROM documents.file_access_log WHERE file_id = $1 ORDER BY occurred_at, id',
        [doc.id],
      );
      expect(audit.rows.map((r) => r.action)).toEqual([
        'UPLOAD_COMPLETED',
        'DOWNLOAD_URL_ISSUED',
      ]);

      await documents.remove(ownerActor(), doc.id);
      const row = await db.pool.query<{ status: string }>(
        'SELECT status FROM documents.file_objects WHERE id = $1',
        [doc.id],
      );
      expect(row.rows[0]?.status).toBe('DELETED');
      await expect(documents.content(token)).rejects.toMatchObject({
        status: 404,
      });
    });
  },
);
