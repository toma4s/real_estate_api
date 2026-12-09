import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import type { DocumentCategory } from '../domain/document-rules.js';
import { DatabaseService } from '../../../database/database.service.js';
import {
  DocumentAccessAction,
  DocumentFileStatus,
  DocumentRecord,
  DocumentRepository,
  DocumentScanStatus,
  DocumentView,
  NewDocument,
} from '../ports/document.repository.js';

/** Bucket for original documents (architecture 8.2). The storage adapter maps it to a location. */
const DOCUMENTS_BUCKET = 'private-docs';

interface DocumentRow {
  id: string;
  property_id: string;
  category: DocumentCategory;
  original_filename: string | null;
  mime_type: string | null;
  size_bytes: string;
  status: DocumentFileStatus;
  scan_status: DocumentScanStatus;
  uploaded_by_user_id: string;
  storage_key: string;
  created_at: Date;
}

const DOCUMENT_SELECT = `
  SELECT f.id, f.property_id, f.category, f.original_filename, f.mime_type, f.size_bytes::text AS size_bytes,
         f.status, f.scan_status, f.uploaded_by_user_id, f.storage_key, f.created_at
    FROM documents.file_objects f`;

/**
 * PostgreSQL adapter for property documents. Uses documents.file_objects with kind DOCUMENT
 * and the property foreign key, and writes documents.file_access_log for audited actions.
 */
@Injectable()
export class PgDocumentRepository implements DocumentRepository {
  constructor(private readonly db: DatabaseService) {}

  async insertUpload(input: NewDocument): Promise<void> {
    await this.db.pool.query(
      `INSERT INTO documents.file_objects
         (id, bucket, storage_key, kind, category, original_filename, mime_type, size_bytes, sha256,
          status, scan_status, uploaded_by_user_id, property_id)
       VALUES ($1, $2, $3, 'DOCUMENT', $4, $5, $6, $7, $8, 'SCANNING', 'PENDING', $9, $10)`,
      [
        input.fileId,
        DOCUMENTS_BUCKET,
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
  }

  async setScanResult(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: DocumentScanStatus;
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

  async listForProperty(propertyId: string): Promise<DocumentView[]> {
    const result = await this.db.pool.query<DocumentRow>(
      `${DOCUMENT_SELECT}
        WHERE f.property_id = $1 AND f.kind = 'DOCUMENT' AND f.deleted_at IS NULL
        ORDER BY f.created_at DESC, f.id`,
      [propertyId],
    );
    return result.rows.map(toView);
  }

  async findDocument(fileId: string): Promise<DocumentRecord | null> {
    const result = await this.db.pool.query<DocumentRow>(
      `${DOCUMENT_SELECT} WHERE f.id = $1 AND f.kind = 'DOCUMENT' AND f.deleted_at IS NULL`,
      [fileId],
    );
    const row = result.rows[0];
    return row ? { ...toView(row), storageKey: row.storage_key } : null;
  }

  async softDelete(
    fileId: string,
    deletedByUserId: string,
    purgeAfter: Date,
  ): Promise<void> {
    await this.db.transaction(async (client: PoolClient) => {
      await client.query(
        `UPDATE documents.file_objects
            SET status = 'DELETED', deleted_at = now(), deleted_by_user_id = $2, purge_after = $3, updated_at = now()
          WHERE id = $1 AND deleted_at IS NULL`,
        [fileId, deletedByUserId, purgeAfter],
      );
      await insertAccess(client, fileId, deletedByUserId, 'DELETED');
    });
  }

  async recordAccess(
    fileId: string,
    userId: string,
    action: DocumentAccessAction,
  ): Promise<void> {
    await insertAccess(this.db.pool, fileId, userId, action);
  }
}

async function insertAccess(
  executor: Pick<PoolClient, 'query'>,
  fileId: string,
  userId: string,
  action: DocumentAccessAction,
): Promise<void> {
  await executor.query(
    `INSERT INTO documents.file_access_log (file_id, accessed_by_user_id, action) VALUES ($1, $2, $3)`,
    [fileId, userId, action],
  );
}

function toView(row: DocumentRow): DocumentView {
  return {
    id: row.id,
    propertyId: row.property_id,
    category: row.category,
    originalFilename: row.original_filename,
    mimeType: row.mime_type,
    sizeBytes: Number(row.size_bytes),
    status: row.status,
    scanStatus: row.scan_status,
    uploadedByUserId: row.uploaded_by_user_id,
    createdAt: row.created_at.toISOString(),
  };
}
