import { Inject, Injectable, Logger } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import {
  OBJECT_STORAGE,
  type ObjectStorage,
} from '../../../common/storage/object-storage.port.js';
import {
  ScannerUnavailableError,
  VIRUS_SCANNER,
  type VirusScanner,
} from '../../../common/security/virus-scanner.port.js';
import { PropertiesService } from '../../properties/services/properties.service.js';
import {
  detectImage,
  MAX_IMAGE_BYTES,
  sanitizeFilename,
} from '../domain/image-detection.js';
import { MEDIA_REPOSITORY } from '../ports/media.repository.js';
import type {
  MediaCategory,
  MediaPatch,
  MediaRepository,
  MediaView,
} from '../ports/media.repository.js';

/**
 * Removed media is kept this many days, then purged. The retention period is open (OD-10),
 * so this is a placeholder until the business sets it.
 */
export const MEDIA_RETENTION_DAYS = 30;

export interface UploadedImage {
  buffer: Buffer;
  originalname?: string;
  size: number;
}

/**
 * Property media (PRD Module 5, US-039 to US-045). Every file goes through the same
 * pipeline: check the bytes, store the original, scan it, and serve it only when the scan
 * came back clean. Without a scanner, files stay SCANNING and are never served.
 */
@Injectable()
export class MediaService {
  private readonly logger = new Logger(MediaService.name);

  constructor(
    @Inject(MEDIA_REPOSITORY) private readonly repo: MediaRepository,
    @Inject(OBJECT_STORAGE) private readonly storage: ObjectStorage,
    @Inject(VIRUS_SCANNER) private readonly scanner: VirusScanner,
    private readonly properties: PropertiesService,
  ) {}

  async list(actor: Actor, propertyId: string): Promise<MediaView[]> {
    await this.properties.get(actor, propertyId);
    return this.repo.listMedia(propertyId);
  }

  async upload(
    actor: Actor,
    propertyId: string,
    file: UploadedImage,
    input: { category: MediaCategory; roomLabel: string | null },
  ): Promise<MediaView> {
    // Reading the property enforces who may add media: the owner, an administrator, or the assigned agent.
    await this.properties.get(actor, propertyId);

    if (file.size > MAX_IMAGE_BYTES) {
      throw new AppError(
        413,
        'PAYLOAD_TOO_LARGE',
        'Images can be up to 25 MB.',
      );
    }
    const detected = detectImage(file.buffer);
    if (!detected) {
      throw new AppError(
        422,
        'UNSUPPORTED_MEDIA_TYPE',
        'Upload a JPEG, PNG, WebP, or HEIC image.',
        [{ field: 'file', message: 'The file is not a supported image.' }],
      );
    }

    const mediaId = randomUUID();
    const fileId = randomUUID();
    const storageKey = `properties/${propertyId}/${fileId}.${detected.extension}`;
    const sha256 = createHash('sha256').update(file.buffer).digest();

    await this.storage.put(storageKey, file.buffer, detected.mime);
    try {
      await this.repo.insertUpload({
        mediaId,
        fileId,
        propertyId,
        category: input.category,
        roomLabel: input.roomLabel,
        storageKey,
        originalFilename: sanitizeFilename(file.originalname),
        mimeType: detected.mime,
        sizeBytes: file.buffer.length,
        sha256,
        uploadedByUserId: actor.userId,
      });
    } catch (error) {
      // Do not leave an unreferenced object behind when the record was not written.
      await this.storage.delete(storageKey).catch(() => undefined);
      throw translateDatabaseError(error);
    }

    await this.scan(fileId, file.buffer, detected.mime);
    const view = await this.repo.findMedia(propertyId, mediaId);
    if (!view) throw new Error('Media disappeared after upload');
    return view;
  }

  async update(
    actor: Actor,
    propertyId: string,
    mediaId: string,
    patch: MediaPatch,
  ): Promise<MediaView> {
    await this.properties.get(actor, propertyId);
    const current = await this.requireMedia(propertyId, mediaId);
    if (patch.isCover === true && current.status !== 'AVAILABLE') {
      throw new AppError(
        409,
        'MEDIA_NOT_AVAILABLE',
        'Only an image that has finished scanning can be the cover.',
      );
    }
    const updated = await this.repo.updateMedia(propertyId, mediaId, patch);
    if (!updated)
      throw new AppError(
        404,
        'MEDIA_NOT_FOUND',
        'The media item does not exist.',
      );
    return updated;
  }

  async remove(
    actor: Actor,
    propertyId: string,
    mediaId: string,
  ): Promise<void> {
    await this.properties.get(actor, propertyId);
    await this.requireMedia(propertyId, mediaId);
    const purgeAfter = new Date(Date.now() + MEDIA_RETENTION_DAYS * 86_400_000);
    const removed = await this.repo.softDeleteMedia(
      propertyId,
      mediaId,
      actor.userId,
      purgeAfter,
    );
    if (!removed)
      throw new AppError(
        404,
        'MEDIA_NOT_FOUND',
        'The media item does not exist.',
      );
  }

  /** Scans the bytes and records the verdict. An unavailable scanner leaves the file SCANNING. */
  private async scan(
    fileId: string,
    buffer: Buffer,
    mimeType: string,
  ): Promise<void> {
    try {
      const verdict = await this.scanner.scan(buffer);
      if (verdict.status === 'CLEAN') {
        await this.repo.setScanResult(fileId, {
          status: 'AVAILABLE',
          scanStatus: 'CLEAN',
          mimeType,
        });
      } else {
        this.logger.warn(
          `Upload ${fileId} was quarantined by the malware scanner.`,
        );
        await this.repo.setScanResult(fileId, {
          status: 'QUARANTINED',
          scanStatus: 'INFECTED',
          mimeType,
        });
      }
    } catch (error) {
      if (error instanceof ScannerUnavailableError) {
        this.logger.warn(`Upload ${fileId} stays SCANNING: ${error.message}`);
        return;
      }
      this.logger.error(
        `Scan of upload ${fileId} failed: ${(error as Error).message}`,
      );
      await this.repo.setScanResult(fileId, {
        status: 'SCANNING',
        scanStatus: 'ERROR',
        mimeType,
      });
    }
  }

  private async requireMedia(
    propertyId: string,
    mediaId: string,
  ): Promise<MediaView> {
    const media = await this.repo.findMedia(propertyId, mediaId);
    if (!media)
      throw new AppError(
        404,
        'MEDIA_NOT_FOUND',
        'The media item does not exist.',
      );
    return media;
  }
}
