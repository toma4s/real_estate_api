import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service.js';
import {
  FileStatus,
  MediaCategory,
  MediaPatch,
  MediaRepository,
  MediaView,
  NewMedia,
  ScanStatus,
} from '../ports/media.repository.js';

/** Bucket name from architecture 8.2. The object-storage adapter maps it to a real location. */
const ORIGINALS_BUCKET = 'private-media-originals';

interface MediaRow {
  id: string;
  property_id: string;
  file_id: string;
  category: MediaCategory;
  room_label: string | null;
  sort_order: number;
  is_cover: boolean;
  created_at: Date;
  status: FileStatus;
  scan_status: ScanStatus;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: string;
}

const MEDIA_SELECT = `
  SELECT pm.id,
         pm.property_id,
         pm.file_id,
         pm.category,
         pm.room_label,
         pm.sort_order,
         pm.is_cover,
         pm.created_at,
         f.status,
         f.scan_status,
         f.original_filename,
         f.mime_type,
         f.size_bytes::text AS size_bytes
    FROM property.property_media pm
    JOIN documents.file_objects f ON f.id = pm.file_id`;

/** PostgreSQL adapter for MediaRepository. Targets property.property_media and documents.file_objects. */
@Injectable()
export class PgMediaRepository implements MediaRepository {
  constructor(private readonly db: DatabaseService) {}

  async insertUpload(input: NewMedia): Promise<void> {
    await this.db.transaction(async (client: PoolClient) => {
      await client.query(
        `INSERT INTO documents.file_objects
           (id, bucket, storage_key, kind, category, original_filename, mime_type, size_bytes, sha256,
            status, scan_status, uploaded_by_user_id, property_id)
         VALUES ($1, $2, $3, 'IMAGE', $4, $5, $6, $7, $8, 'SCANNING', 'PENDING', $9, $10)`,
        [
          input.fileId,
          ORIGINALS_BUCKET,
          input.storageKey,
          input.category,
          input.originalFilename,
          input.mimeType,
          input.sizeBytes,
          input.sha256,
          input.uploadedByUserId,
          input.propertyId,
        ],
      );
      await client.query(
        `INSERT INTO property.property_media (id, property_id, file_id, category, room_label, sort_order)
         VALUES ($1, $2, $3, $4, $5,
                 (SELECT COALESCE(MAX(sort_order) + 1, 0)
                    FROM property.property_media
                   WHERE property_id = $2 AND deleted_at IS NULL))`,
        [
          input.mediaId,
          input.propertyId,
          input.fileId,
          input.category,
          input.roomLabel,
        ],
      );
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
    const decided =
      result.scanStatus === 'CLEAN' || result.scanStatus === 'INFECTED';
    await this.db.pool.query(
      `UPDATE documents.file_objects
          SET status = $2,
              scan_status = $3,
              mime_type = $4,
              scanned_at = CASE WHEN $5::boolean THEN now() ELSE scanned_at END,
              updated_at = now()
        WHERE id = $1 AND status = 'SCANNING'`,
      [fileId, result.status, result.scanStatus, result.mimeType, decided],
    );
  }

  async listMedia(propertyId: string): Promise<MediaView[]> {
    const result = await this.db.pool.query<MediaRow>(
      `${MEDIA_SELECT}
        WHERE pm.property_id = $1 AND pm.deleted_at IS NULL
        ORDER BY pm.sort_order, pm.created_at, pm.id`,
      [propertyId],
    );
    return result.rows.map(toView);
  }

  async findMedia(
    propertyId: string,
    mediaId: string,
  ): Promise<MediaView | null> {
    const result = await this.db.pool.query<MediaRow>(
      `${MEDIA_SELECT} WHERE pm.id = $1 AND pm.property_id = $2 AND pm.deleted_at IS NULL`,
      [mediaId, propertyId],
    );
    return result.rows[0] ? toView(result.rows[0]) : null;
  }

  async updateMedia(
    propertyId: string,
    mediaId: string,
    patch: MediaPatch,
  ): Promise<MediaView | null> {
    const updated = await this.db.transaction(async (client: PoolClient) => {
      // Confirm the target exists before any other row changes, so a miss commits nothing.
      const exists = await client.query(
        `SELECT 1 FROM property.property_media
          WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL
            FOR UPDATE`,
        [mediaId, propertyId],
      );
      if ((exists.rowCount ?? 0) === 0) return false;

      // At most one cover per property (uq_property_media__cover). Clear the old cover first.
      if (patch.isCover === true) {
        await client.query(
          `UPDATE property.property_media
              SET is_cover = false
            WHERE property_id = $1 AND id <> $2 AND is_cover AND deleted_at IS NULL`,
          [propertyId, mediaId],
        );
      }
      const result = await client.query<{ file_id: string }>(
        `UPDATE property.property_media
            SET category = COALESCE($3, category),
                room_label = CASE WHEN $4::boolean THEN $5 ELSE room_label END,
                sort_order = COALESCE($6, sort_order),
                is_cover = COALESCE($7, is_cover)
          WHERE id = $2 AND property_id = $1 AND deleted_at IS NULL
          RETURNING file_id`,
        [
          propertyId,
          mediaId,
          patch.category ?? null,
          patch.roomLabel !== undefined,
          patch.roomLabel ?? null,
          patch.sortOrder ?? null,
          patch.isCover ?? null,
        ],
      );
      const row = result.rows[0];
      if (!row) return false;
      if (patch.category) {
        // The retention category follows the media category.
        await client.query(
          `UPDATE documents.file_objects SET category = $2, updated_at = now() WHERE id = $1`,
          [row.file_id, patch.category],
        );
      }
      return true;
    });
    return updated ? this.findMedia(propertyId, mediaId) : null;
  }

  async softDeleteMedia(
    propertyId: string,
    mediaId: string,
    deletedByUserId: string,
    purgeAfter: Date,
  ): Promise<boolean> {
    return this.db.transaction(async (client: PoolClient) => {
      const result = await client.query<{ file_id: string }>(
        `UPDATE property.property_media
            SET deleted_at = now(), is_cover = false
          WHERE id = $1 AND property_id = $2 AND deleted_at IS NULL
          RETURNING file_id`,
        [mediaId, propertyId],
      );
      const row = result.rows[0];
      if (!row) return false;
      await client.query(
        `UPDATE documents.file_objects
            SET status = 'DELETED',
                deleted_at = now(),
                deleted_by_user_id = $2,
                purge_after = $3,
                updated_at = now()
          WHERE id = $1`,
        [row.file_id, deletedByUserId, purgeAfter],
      );
      return true;
    });
  }
}

function toView(row: MediaRow): MediaView {
  return {
    id: row.id,
    propertyId: row.property_id,
    fileId: row.file_id,
    category: row.category,
    roomLabel: row.room_label,
    sortOrder: row.sort_order,
    isCover: row.is_cover,
    status: row.status,
    scanStatus: row.scan_status,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    createdAt: row.created_at.toISOString(),
  };
}
