import type {
  MediaPatch,
  MediaRepository,
  MediaView,
  NewMedia,
  ScanStatus,
} from '../../src/modules/media/ports/media.repository.js';
import type { ObjectStorage } from '../../src/common/storage/object-storage.port.js';
import type {
  ScanVerdict,
  VirusScanner,
} from '../../src/common/security/virus-scanner.port.js';
import { ScannerUnavailableError } from '../../src/common/security/virus-scanner.port.js';
import type { InMemoryStore } from './in-memory-store.js';

export class InMemoryMediaRepository implements MediaRepository {
  constructor(private readonly store: InMemoryStore) {}

  async insertUpload(input: NewMedia): Promise<void> {
    this.store.files.set(input.fileId, {
      id: input.fileId,
      storageKey: input.storageKey,
      status: 'SCANNING',
      scanStatus: 'PENDING',
      category: input.category,
      originalFilename: input.originalFilename,
      mimeType: input.mimeType,
      sizeBytes: input.sizeBytes,
      deleted: false,
    });
    const sortOrder = this.store.media.filter(
      (m) => m.propertyId === input.propertyId && !m.deleted,
    ).length;
    this.store.media.push({
      id: input.mediaId,
      propertyId: input.propertyId,
      fileId: input.fileId,
      category: input.category,
      roomLabel: input.roomLabel,
      sortOrder,
      isCover: false,
      createdAt: new Date(),
      deleted: false,
    });
  }

  async setScanResult(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: ScanStatus;
      mimeType: string;
    },
  ): Promise<void> {
    const file = this.store.files.get(fileId);
    if (!file || file.status !== 'SCANNING') return;
    file.status = result.status;
    file.scanStatus = result.scanStatus;
    file.mimeType = result.mimeType;
  }

  async listMedia(propertyId: string): Promise<MediaView[]> {
    return this.store.media
      .filter((m) => m.propertyId === propertyId && !m.deleted)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((m) => this.store.toMediaView(m));
  }

  async findMedia(
    propertyId: string,
    mediaId: string,
  ): Promise<MediaView | null> {
    const row = this.store.media.find(
      (m) => m.id === mediaId && m.propertyId === propertyId && !m.deleted,
    );
    return row ? this.store.toMediaView(row) : null;
  }

  async updateMedia(
    propertyId: string,
    mediaId: string,
    patch: MediaPatch,
  ): Promise<MediaView | null> {
    const row = this.store.media.find(
      (m) => m.id === mediaId && m.propertyId === propertyId && !m.deleted,
    );
    if (!row) return null;
    if (patch.isCover === true) {
      for (const other of this.store.media) {
        if (other.propertyId === propertyId && other.id !== mediaId)
          other.isCover = false;
      }
    }
    if (patch.category) {
      row.category = patch.category;
      const file = this.store.files.get(row.fileId);
      if (file) file.category = patch.category;
    }
    if (patch.roomLabel !== undefined) row.roomLabel = patch.roomLabel;
    if (patch.sortOrder !== undefined) row.sortOrder = patch.sortOrder;
    if (patch.isCover !== undefined) row.isCover = patch.isCover;
    return this.store.toMediaView(row);
  }

  async softDeleteMedia(
    propertyId: string,
    mediaId: string,
    _deletedByUserId: string,
    _purgeAfter: Date,
  ): Promise<boolean> {
    const row = this.store.media.find(
      (m) => m.id === mediaId && m.propertyId === propertyId && !m.deleted,
    );
    if (!row) return false;
    row.deleted = true;
    row.isCover = false;
    const file = this.store.files.get(row.fileId);
    if (file) {
      file.status = 'DELETED';
      file.deleted = true;
    }
    return true;
  }
}

/** Keeps bytes in memory. Keys are checked the same way as the filesystem adapter. */
export class InMemoryObjectStorage implements ObjectStorage {
  readonly objects = new Map<string, { body: Buffer; contentType: string }>();

  async put(key: string, body: Buffer, contentType: string): Promise<void> {
    if (
      !/^[A-Za-z0-9][A-Za-z0-9/_.-]{0,511}$/.test(key) ||
      key.includes('..')
    ) {
      throw new Error('Unsafe storage key rejected');
    }
    if (this.objects.has(key)) throw new Error('Object already exists');
    this.objects.set(key, { body, contentType });
  }

  async get(key: string): Promise<Buffer> {
    const object = this.objects.get(key);
    if (!object) throw new Error('Not found');
    return object.body;
  }

  async delete(key: string): Promise<void> {
    this.objects.delete(key);
  }
}

/**
 * Test scanner. A file containing the EICAR test string is infected. The `available` flag
 * simulates an unreachable scanner, so the file must stay SCANNING.
 */
export class FakeScanner implements VirusScanner {
  available = true;

  async scan(body: Buffer): Promise<ScanVerdict> {
    if (!this.available)
      throw new ScannerUnavailableError('Scanner offline (test)');
    if (body.includes('EICAR-STANDARD-ANTIVIRUS-TEST-FILE')) {
      return { status: 'INFECTED', signature: 'Eicar-Test-Signature' };
    }
    return { status: 'CLEAN' };
  }
}
