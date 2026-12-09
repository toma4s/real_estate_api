import { beforeEach, describe, expect, it } from 'vitest';
import { InMemoryAgentRepository } from '../../../../test/support/in-memory-agent.repository.js';
import {
  actorFor,
  addAgent,
  addUser,
  KOCHI_ID,
  seededStore,
  validPropertyInput,
} from '../../../../test/support/domain-fixtures.js';
import { InMemoryPropertyRepository } from '../../../../test/support/in-memory-property.repository.js';
import {
  FakeScanner,
  InMemoryMediaRepository,
  InMemoryObjectStorage,
} from '../../../../test/support/in-memory-media.repository.js';
import { InMemoryStore } from '../../../../test/support/in-memory-store.js';
import { AssignmentService } from '../../agents/services/assignment.service.js';
import { PropertiesService } from '../../properties/services/properties.service.js';
import { MAX_IMAGE_BYTES } from '../domain/image-detection.js';
import { MediaService } from './media.service.js';

const OWNER = '00000000-0000-0000-0000-00000000000a';
const AGENT = 'agent-kochi';
const JPEG = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.alloc(256, 3),
]);
const EICAR = Buffer.concat([
  Buffer.from([0xff, 0xd8, 0xff, 0xe0]),
  Buffer.from('EICAR-STANDARD-ANTIVIRUS-TEST-FILE'),
]);

describe('MediaService', () => {
  let store: InMemoryStore;
  let scanner: FakeScanner;
  let storage: InMemoryObjectStorage;
  let media: MediaService;
  let propertyId: string;

  beforeEach(async () => {
    store = seededStore();
    addUser(store, OWNER, 'Sample Owner', ['OWNER']);
    addAgent(store, AGENT, { cityId: KOCHI_ID });
    const agents = new InMemoryAgentRepository(store);
    const properties = new PropertiesService(
      new InMemoryPropertyRepository(store),
      new AssignmentService(agents, agents),
    );
    const created = await properties.create(actorFor(OWNER, ['OWNER']), {
      ...validPropertyInput(),
    } as Parameters<PropertiesService['create']>[1]);
    propertyId = created.id;

    scanner = new FakeScanner();
    storage = new InMemoryObjectStorage();
    media = new MediaService(
      new InMemoryMediaRepository(store),
      storage,
      scanner,
      properties,
    );
  });

  const owner = () => actorFor(OWNER, ['OWNER']);

  it('stores, scans, and serves a clean image', async () => {
    const view = await media.upload(
      owner(),
      propertyId,
      { buffer: JPEG, originalname: 'front.jpg', size: JPEG.length },
      {
        category: 'EXTERIOR',
        roomLabel: null,
      },
    );

    expect(view).toMatchObject({
      status: 'AVAILABLE',
      scanStatus: 'CLEAN',
      mimeType: 'image/jpeg',
      category: 'EXTERIOR',
    });
    expect(storage.objects.size).toBe(1);
    const [key] = [...storage.objects.keys()];
    expect(key).toMatch(
      new RegExp(`^properties/${propertyId}/[0-9a-f-]{36}\\.jpg$`),
    );
  });

  it('quarantines an infected file and never lets it become the cover', async () => {
    const view = await media.upload(
      owner(),
      propertyId,
      { buffer: EICAR, originalname: 'x.jpg', size: EICAR.length },
      {
        category: 'INTERIOR',
        roomLabel: 'Kitchen',
      },
    );
    expect(view).toMatchObject({
      status: 'QUARANTINED',
      scanStatus: 'INFECTED',
      roomLabel: 'Kitchen',
    });

    await expect(
      media.update(owner(), propertyId, view.id, { isCover: true }),
    ).rejects.toMatchObject({
      status: 409,
      code: 'MEDIA_NOT_AVAILABLE',
    });
  });

  it('keeps a file SCANNING while the scanner is unavailable, and does not allow it as the cover', async () => {
    scanner.available = false;
    const view = await media.upload(
      owner(),
      propertyId,
      { buffer: JPEG, originalname: 'a.jpg', size: JPEG.length },
      {
        category: 'EXTERIOR',
        roomLabel: null,
      },
    );
    expect(view).toMatchObject({ status: 'SCANNING', scanStatus: 'PENDING' });
    await expect(
      media.update(owner(), propertyId, view.id, { isCover: true }),
    ).rejects.toMatchObject({ status: 409 });
  });

  it('refuses content that is not an accepted image, whatever its file name says', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    await expect(
      media.upload(
        owner(),
        propertyId,
        { buffer: html, originalname: 'photo.jpg', size: html.length },
        {
          category: 'EXTERIOR',
          roomLabel: null,
        },
      ),
    ).rejects.toMatchObject({ status: 422, code: 'UNSUPPORTED_MEDIA_TYPE' });
    expect(storage.objects.size).toBe(0);
  });

  it('refuses files over the size limit', async () => {
    await expect(
      media.upload(
        owner(),
        propertyId,
        { buffer: JPEG, originalname: 'big.jpg', size: MAX_IMAGE_BYTES + 1 },
        {
          category: 'EXTERIOR',
          roomLabel: null,
        },
      ),
    ).rejects.toMatchObject({ status: 413 });
  });

  it('makes exactly one cover per property and moves it when another image is chosen', async () => {
    const first = await media.upload(
      owner(),
      propertyId,
      { buffer: JPEG, originalname: '1.jpg', size: JPEG.length },
      { category: 'EXTERIOR', roomLabel: null },
    );
    const second = await media.upload(
      owner(),
      propertyId,
      { buffer: JPEG, originalname: '2.jpg', size: JPEG.length },
      { category: 'EXTERIOR', roomLabel: null },
    );

    await media.update(owner(), propertyId, first.id, { isCover: true });
    await media.update(owner(), propertyId, second.id, { isCover: true });

    const list = await media.list(owner(), propertyId);
    expect(list.filter((m) => m.isCover).map((m) => m.id)).toEqual([second.id]);
  });

  it('removes an item from the gallery without deleting other items', async () => {
    const keep = await media.upload(
      owner(),
      propertyId,
      { buffer: JPEG, originalname: 'keep.jpg', size: JPEG.length },
      { category: 'ROOM', roomLabel: 'Bedroom' },
    );
    const drop = await media.upload(
      owner(),
      propertyId,
      { buffer: JPEG, originalname: 'drop.jpg', size: JPEG.length },
      { category: 'ROOM', roomLabel: 'Hall' },
    );

    await media.remove(owner(), propertyId, drop.id);

    expect((await media.list(owner(), propertyId)).map((m) => m.id)).toEqual([
      keep.id,
    ]);
  });

  it('lets the assigned agent upload, and hides the property from an unassigned agent', async () => {
    const view = await media.upload(
      actorFor(AGENT, ['AGENT']),
      propertyId,
      { buffer: JPEG, originalname: 'a.jpg', size: JPEG.length },
      {
        category: 'EXTERIOR',
        roomLabel: null,
      },
    );
    expect(view.status).toBe('AVAILABLE');

    addAgent(store, 'agent-other', { cityId: KOCHI_ID });
    await expect(
      media.upload(
        actorFor('agent-other', ['AGENT']),
        propertyId,
        { buffer: JPEG, originalname: 'b.jpg', size: JPEG.length },
        {
          category: 'EXTERIOR',
          roomLabel: null,
        },
      ),
    ).rejects.toMatchObject({ status: 404 });
  });
});
