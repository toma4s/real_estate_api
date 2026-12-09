import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AppConfigType } from '../src/config/app.config.js';
import { DatabaseService } from '../src/database/database.service.js';
import { LocalObjectStorage } from '../src/common/storage/local-object-storage.js';
import { PgAgentRepository } from '../src/modules/agents/infrastructure/pg-agent.repository.js';
import { AssignmentService } from '../src/modules/agents/services/assignment.service.js';
import { PgInspectionRepository } from '../src/modules/inspections/infrastructure/pg-inspection.repository.js';
import { InspectionsService } from '../src/modules/inspections/services/inspections.service.js';
import { PgListingRepository } from '../src/modules/listings/infrastructure/pg-listing.repository.js';
import { ListingsService } from '../src/modules/listings/services/listings.service.js';
import { PgMediaRepository } from '../src/modules/media/infrastructure/pg-media.repository.js';
import { MediaService } from '../src/modules/media/services/media.service.js';
import { PgPropertyRepository } from '../src/modules/properties/infrastructure/pg-property.repository.js';
import { PropertiesService } from '../src/modules/properties/services/properties.service.js';
import { actorFor, KOCHI_ID } from './support/domain-fixtures.js';
import { FakeScanner } from './support/in-memory-media.repository.js';

/**
 * Sprint 3 and 4 against the real schema: the inspection workflow, its effect on the property,
 * and the public search with radius, sorting, and city aliases. Skipped unless SMOKE_DATABASE_URL
 * names a disposable database.
 */
const url = process.env.SMOKE_DATABASE_URL;

describe.skipIf(!url)(
  'Inspections and listings against the real schema (smoke)',
  () => {
    let db: DatabaseService;
    let storageRoot: string;
    let owner: string;
    let agent: string;
    let propertyId: string;
    let inspectionId: string;
    let propertyVersion = 1;
    let properties: PropertiesService;
    let inspections: InspectionsService;
    let listings: ListingsService;
    let media: MediaService;

    const ownerActor = () => actorFor(owner, ['OWNER']);
    const agentActor = () => actorFor(agent, ['AGENT']);

    beforeAll(async () => {
      db = new DatabaseService({ databaseUrl: url } as AppConfigType);
      storageRoot = await mkdtemp(join(tmpdir(), 'rplmp-smoke34-'));
      const storage = new LocalObjectStorage(storageRoot);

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
      owner = await createUser(
        'owner.smoke34@example.invalid',
        'Smoke Owner 34',
        'OWNER',
      );
      agent = await createUser(
        'agent.smoke34@example.invalid',
        'Smoke Agent 34',
        'AGENT',
      );

      const agents = new PgAgentRepository(db);
      await agents.insertProfile(
        agent,
        '00000000-0000-0000-0000-000000000301',
        {
          availability: 'AVAILABLE',
          capacityProperties: 10,
          capacityTenants: 5,
          homeCityId: KOCHI_ID,
          specialties: [],
        },
      );

      const propertyRepo = new PgPropertyRepository(db);
      const assignments = new AssignmentService(agents, agents);
      properties = new PropertiesService(propertyRepo, assignments);
      inspections = new InspectionsService(
        new PgInspectionRepository(db),
        propertyRepo,
        storage,
        new FakeScanner(),
        properties,
      );
      media = new MediaService(
        new PgMediaRepository(db),
        storage,
        new FakeScanner(),
        properties,
      );
      listings = new ListingsService(new PgListingRepository(db), storage);
    }, 60_000);

    afterAll(async () => {
      await db?.onModuleDestroy();
      if (storageRoot) await rm(storageRoot, { recursive: true, force: true });
    });

    it('creates a property, sends it to inspection, and schedules its initial inspection', async () => {
      const created = await properties.create(ownerActor(), {
        name: 'Smoke Listing 34',
        propertyType: 'APARTMENT',
        description: 'A smoke property for the inspection and listing checks.',
        addressLine1: '9 Smoke Avenue',
        cityId: KOCHI_ID,
        postalCode: '682011',
        latitude: 9.9816,
        longitude: 76.2999,
        bedrooms: 2,
        bathrooms: 1,
        areaValue: '950.00',
        areaUnit: 'SQFT',
        furnishedStatus: 'UNFURNISHED',
        rentAmount: '18000.00',
        securityDeposit: '36000.00',
        currency: 'INR',
        availableFrom: '2027-04-01',
        inspectionIntervalMonths: 6,
      } as Parameters<PropertiesService['create']>[1]);
      propertyId = created.id;
      expect(created.activeAgent?.userId).toBe(agent);

      const submitted = await properties.submit(ownerActor(), propertyId, 1);
      propertyVersion = submitted.version;
      const scheduled = await inspections.schedule(agentActor(), propertyId, {
        type: 'INITIAL',
        scheduledFor: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
      });
      inspectionId = scheduled.id;
      expect(scheduled.items).toHaveLength(8);
      expect(scheduled.status).toBe('SCHEDULED');
    });

    it('runs the inspection to submission, which moves the property to ready for review', async () => {
      const started = await inspections.start(agentActor(), inspectionId, 1);
      let version = started.version;
      for (const area of [
        'WALLS',
        'FLOORING',
        'DOORS',
        'WINDOWS',
        'ELECTRICAL',
        'PLUMBING',
        'APPLIANCES',
        'FURNITURE',
      ]) {
        await inspections.rate(agentActor(), inspectionId, area, {
          condition: area === 'DOORS' ? 'POOR' : 'GOOD',
          notes: null,
        });
      }
      const submitted = await inspections.submit(
        agentActor(),
        inspectionId,
        version,
      );
      version = submitted.version;
      expect(submitted).toMatchObject({
        status: 'SUBMITTED',
        overallScore: 92.5,
        scoreFormulaVersion: 1,
      });

      const property = await properties.get(ownerActor(), propertyId);
      expect(property.status).toBe('READY_FOR_REVIEW');
      propertyVersion = property.version;
    });

    it('records an amendment, recalculates the score, and keeps the report consistent', async () => {
      const amended = await inspections.amend(agentActor(), inspectionId, {
        area: 'DOORS',
        condition: 'GOOD',
        notes: null,
        reason: 'Door re-hung after the visit',
      });
      expect(amended.overallScore).toBe(100);
      const amendments = await inspections.amendments(
        ownerActor(),
        inspectionId,
      );
      expect(amendments).toHaveLength(1);
      expect(amendments[0]).toMatchObject({
        itemArea: 'DOORS',
        oldValues: { condition: 'POOR', score: 40 },
      });
      const report = await inspections.report(ownerActor(), inspectionId);
      expect(report.areas).toHaveLength(8);
    });

    it('publishes the property once a cover photo is scanned, and then finds it by alias and radius', async () => {
      const jpeg = Buffer.concat([
        Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
        Buffer.alloc(64, 5),
      ]);
      const photo = await media.upload(
        agentActor(),
        propertyId,
        { buffer: jpeg, originalname: 'front.jpg', size: jpeg.length },
        { category: 'EXTERIOR', roomLabel: null },
      );
      await media.update(agentActor(), propertyId, photo.id, { isCover: true });
      const published = await properties.publish(
        agentActor(),
        propertyId,
        propertyVersion,
      );
      expect(published.status).toBe('PUBLISHED');

      const byAlias = await listings.search({ q: 'Cochin' });
      expect(byAlias.items.map((item) => item.id)).toContain(propertyId);

      const nearby = await listings.search({
        latitude: '9.98',
        longitude: '76.30',
        radiusKm: '5',
        sort: 'distance',
      });
      const found = nearby.items.find((item) => item.id === propertyId);
      expect(found).toBeDefined();
      expect(found?.distanceKm).not.toBeNull();
      expect(found?.coverMediaId).toBe(photo.id);
    });

    it('sorts search results by rent as numbers', async () => {
      const ascending = await listings.search({
        q: 'Smoke Listing 34',
        sort: 'rent_asc',
      });
      expect(ascending.items.length).toBeGreaterThan(0);
      const rents = ascending.items.map((item) => Number(item.rentAmount));
      expect(rents).toEqual([...rents].sort((a, b) => a - b));
    });

    it('hides the listing details that are not public', async () => {
      const detail = await listings.detail(propertyId);
      expect(detail).not.toHaveProperty('addressLine1');
      expect(detail).not.toHaveProperty('ownerUserId');
      expect(detail.latitude).toBe(9.982);
    });
  },
);
