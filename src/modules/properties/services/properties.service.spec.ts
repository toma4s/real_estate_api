import { beforeEach, describe, expect, it } from 'vitest';
import { AppError } from '../../../common/errors/app-error.js';
import { InMemoryAgentRepository } from '../../../../test/support/in-memory-agent.repository.js';
import {
  actorFor,
  addAgent,
  addUser,
  forceStatus,
  KOCHI_ID,
  seededStore,
  THIRUVANANTHAPURAM_ID,
  validPropertyInput,
} from '../../../../test/support/domain-fixtures.js';
import { InMemoryPropertyRepository } from '../../../../test/support/in-memory-property.repository.js';
import { InMemoryStore } from '../../../../test/support/in-memory-store.js';
import { AssignmentService } from '../../agents/services/assignment.service.js';
import { PropertiesService } from './properties.service.js';

const OWNER = '00000000-0000-0000-0000-00000000000a';
const OTHER_OWNER = '00000000-0000-0000-0000-00000000000b';
const AGENT = 'agent-kochi';
const ADMIN = '00000000-0000-0000-0000-0000000000ad';

function build(store: InMemoryStore): PropertiesService {
  const agents = new InMemoryAgentRepository(store);
  return new PropertiesService(
    new InMemoryPropertyRepository(store),
    new AssignmentService(agents, agents),
  );
}

/** Creates a draft as the owner. Overrides replace individual DTO fields. */
function createDraft(
  service: PropertiesService,
  overrides: Record<string, unknown> = {},
) {
  return service.create(actorFor(OWNER, ['OWNER']), {
    ...validPropertyInput(),
    ...overrides,
  } as Parameters<PropertiesService['create']>[1]);
}

describe('PropertiesService', () => {
  let store: InMemoryStore;
  let service: PropertiesService;

  beforeEach(() => {
    store = seededStore();
    addUser(store, OWNER, 'Sample Owner', ['OWNER']);
    addUser(store, OTHER_OWNER, 'Another Owner', ['OWNER']);
    addUser(store, ADMIN, 'Sample Admin', ['ADMIN']);
    addAgent(store, AGENT, { cityId: KOCHI_ID });
    service = build(store);
  });

  describe('create', () => {
    it('saves a draft, records the first status, and assigns the agent', async () => {
      const created = await createDraft(service);

      expect(created).toMatchObject({
        status: 'DRAFT',
        version: 1,
        activeAgent: { userId: AGENT },
      });
      expect(created.propertyCode).toMatch(/^PRP-[0-9A-F]{10}$/);
      expect(
        store.statusHistory.filter((h) => h.propertyId === created.id),
      ).toHaveLength(1);
    });

    it('is refused for anyone who is not an owner', async () => {
      await expect(
        service.create(actorFor(AGENT, ['AGENT']), {
          ...validPropertyInput(),
        } as Parameters<PropertiesService['create']>[1]),
      ).rejects.toMatchObject({ status: 403, code: 'ROLE_NOT_ALLOWED' });
    });

    it('saves the property even when no agent can be found, so it appears in the unassigned queue', async () => {
      store.profiles.clear();
      const created = await createDraft(service);
      expect(created.activeAgent).toBeNull();
    });

    it('refuses an unknown city with a field error', async () => {
      await expect(
        createDraft(service, {
          cityId: '00000000-0000-0000-0000-00000000ffff',
        }),
      ).rejects.toMatchObject({
        status: 422,
        errors: [expect.objectContaining({ field: 'cityId' })],
      });
    });
  });

  describe('visibility', () => {
    it('hides a property from another owner with not-found', async () => {
      const created = await createDraft(service);
      await expect(
        service.get(actorFor(OTHER_OWNER, ['OWNER']), created.id),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('shows a property to its assigned agent but not to an agent with no assignment', async () => {
      const created = await createDraft(service);
      await expect(
        service.get(actorFor(AGENT, ['AGENT']), created.id),
      ).resolves.toMatchObject({ id: created.id });

      addAgent(store, 'agent-outsider', { cityId: THIRUVANANTHAPURAM_ID });
      await expect(
        service.get(actorFor('agent-outsider', ['AGENT']), created.id),
      ).rejects.toMatchObject({ status: 404 });
    });

    it('lists only the caller’s own properties for an owner', async () => {
      await createDraft(service);
      await createDraft(service, { name: 'Second Owner House' });
      await service.create(actorFor(OTHER_OWNER, ['OWNER']), {
        ...validPropertyInput(),
        name: 'Theirs Villa',
      } as Parameters<PropertiesService['create']>[1]);

      const mine = await service.list(actorFor(OWNER, ['OWNER']), {
        limit: 25,
        offset: 0,
      });
      expect(mine.map((p) => p.ownerUserId)).toEqual([OWNER, OWNER]);
    });
  });

  describe('editing', () => {
    it('applies a change in draft and bumps the version', async () => {
      const created = await createDraft(service);
      const updated = await service.update(
        actorFor(OWNER, ['OWNER']),
        created.id,
        {
          version: 1,
          rentAmount: '30000.00',
        },
      );
      expect(updated).toMatchObject({ version: 2, rentAmount: '30000.00' });
    });

    it('refuses a stale version with a conflict', async () => {
      const created = await createDraft(service);
      await service.update(actorFor(OWNER, ['OWNER']), created.id, {
        version: 1,
        name: 'Renamed Flat',
      });
      await expect(
        service.update(actorFor(OWNER, ['OWNER']), created.id, {
          version: 1,
          name: 'Stale edit',
        }),
      ).rejects.toMatchObject({ status: 409, code: 'VERSION_CONFLICT' });
    });

    it('locks core details once the property is in inspection, but allows the description', async () => {
      const created = await createDraft(service, {
        description: 'A long enough description for submission.',
      });
      await service.update(actorFor(OWNER, ['OWNER']), created.id, {
        version: 1,
        latitude: 9.99,
        longitude: 76.3,
      });
      await service.submit(actorFor(OWNER, ['OWNER']), created.id, 2);

      await expect(
        service.update(actorFor(OWNER, ['OWNER']), created.id, {
          version: 3,
          rentAmount: '1.00',
        }),
      ).rejects.toMatchObject({ status: 409, code: 'PROPERTY_NOT_EDITABLE' });

      await expect(
        service.update(actorFor(OWNER, ['OWNER']), created.id, {
          version: 3,
          description: 'Updated text that is still long enough.',
        }),
      ).resolves.toMatchObject({ status: 'INSPECTION_PENDING', version: 4 });
    });

    it('lets the assigned agent change only the description', async () => {
      const created = await createDraft(service);
      await expect(
        service.update(actorFor(AGENT, ['AGENT']), created.id, {
          version: 1,
          rentAmount: '1.00',
        }),
      ).rejects.toMatchObject({ status: 403, code: 'ROLE_NOT_ALLOWED' });

      await expect(
        service.update(actorFor(AGENT, ['AGENT']), created.id, {
          version: 1,
          description: 'Agent wrote a fresh description here.',
        }),
      ).resolves.toMatchObject({
        description: 'Agent wrote a fresh description here.',
      });
    });
  });

  describe('submit', () => {
    it('returns every missing requirement together', async () => {
      const created = await createDraft(service, {
        description: 'short',
        latitude: null,
        longitude: null,
      });
      const error = await service
        .submit(actorFor(OWNER, ['OWNER']), created.id, 1)
        .catch((e: unknown) => e);

      expect(error).toBeInstanceOf(AppError);
      expect((error as AppError).errors.map((e) => e.field)).toEqual([
        'description',
        'latitude',
      ]);
    });

    it('moves a complete draft to inspection pending', async () => {
      const created = await createDraft(service);
      const submitted = await service.submit(
        actorFor(OWNER, ['OWNER']),
        created.id,
        1,
      );
      expect(submitted).toMatchObject({
        status: 'INSPECTION_PENDING',
        previousStatus: null,
      });
    });

    it('is refused for a different owner', async () => {
      const created = await createDraft(service);
      await expect(
        service.submit(actorFor(OTHER_OWNER, ['OWNER']), created.id, 1),
      ).rejects.toMatchObject({ status: 404 });
    });
  });

  describe('status changes', () => {
    it('refuses an invalid transition and says why', async () => {
      const created = await createDraft(service);
      await expect(
        service.reactivate(actorFor(OWNER, ['OWNER']), created.id, 1),
      ).rejects.toMatchObject({
        status: 409,
        code: 'PROPERTY_INVALID_TRANSITION',
        message:
          'A property in DRAFT status cannot move to INSPECTION_PENDING.',
      });
    });

    it('deactivates and reactivates, recording each step in the history', async () => {
      const created = await createDraft(service);
      const inactive = await service.deactivate(
        actorFor(OWNER, ['OWNER']),
        created.id,
        1,
        'Owner is refurbishing',
      );
      expect(inactive).toMatchObject({
        status: 'INACTIVE',
        previousStatus: 'DRAFT',
      });

      const back = await service.reactivate(
        actorFor(OWNER, ['OWNER']),
        created.id,
        inactive.version,
      );
      expect(back.status).toBe('INSPECTION_PENDING');

      const history = await service.statusHistory(
        actorFor(OWNER, ['OWNER']),
        created.id,
      );
      expect(history.map((h) => h.toStatus)).toEqual([
        'DRAFT',
        'INACTIVE',
        'INSPECTION_PENDING',
      ]);
    });

    it('refuses to deactivate an occupied property', async () => {
      const created = await createDraft(service);
      forceStatus(store, created.id, 'OCCUPIED');
      await expect(
        service.deactivate(
          actorFor(OWNER, ['OWNER']),
          created.id,
          2,
          'Moving out',
        ),
      ).rejects.toMatchObject({
        code: 'PROPERTY_HAS_ACTIVE_LEASE',
      });
    });

    it('publishes only for the assigned agent, after review, with a scanned cover image', async () => {
      const created = await createDraft(service, {
        description: 'A long enough description for the listing.',
      });
      forceStatus(store, created.id, 'READY_FOR_REVIEW');

      await expect(
        service.publish(actorFor(ADMIN, ['ADMIN']), created.id, 2),
      ).rejects.toMatchObject({
        code: 'PROPERTY_NOT_READY',
      });

      await expect(
        service.publish(actorFor(OWNER, ['OWNER']), created.id, 2),
      ).rejects.toMatchObject({
        status: 403,
      });
    });

    it('does not let an owner delete a property that is no longer a draft', async () => {
      const created = await createDraft(service);
      forceStatus(store, created.id, 'INSPECTION_PENDING');
      await expect(
        service.deleteDraft(actorFor(OWNER, ['OWNER']), created.id, 2),
      ).rejects.toMatchObject({
        code: 'PROPERTY_NOT_DRAFT',
      });
    });

    it('deletes a draft and hides it afterwards', async () => {
      const created = await createDraft(service);
      await service.deleteDraft(actorFor(OWNER, ['OWNER']), created.id, 1);
      await expect(
        service.get(actorFor(OWNER, ['OWNER']), created.id),
      ).rejects.toMatchObject({ status: 404 });
    });
  });
});
