import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service.js';
import { INSPECTION_AREAS } from '../domain/inspection-rules.js';
import type {
  Condition,
  InspectionArea,
  InspectionStatus,
  SchedulableType,
} from '../domain/inspection-rules.js';
import type {
  AmendmentView,
  InspectionRepository,
  InspectionView,
  ItemView,
  NewInspection,
  OverdueView,
  PhotoView,
} from '../ports/inspection.repository.js';

/** Bucket for inspection photos (architecture 8.2). */
const INSPECTION_BUCKET = 'private-inspections';

interface InspectionRow {
  id: string;
  inspection_code: string;
  property_id: string;
  inspection_type: SchedulableType;
  status: InspectionStatus;
  scheduled_for: Date;
  inspector_user_id: string;
  inspector_name: string;
  reminder_due_at: Date | null;
  started_at: Date | null;
  submitted_at: Date | null;
  cancelled_at: Date | null;
  cancel_reason: string | null;
  overall_score: number | null;
  score_formula_version: number | null;
  version: number;
  items: {
    area: InspectionArea;
    condition: Condition | null;
    score: number | null;
    notes: string | null;
    ratedAt: string | null;
  }[];
}

const INSPECTION_SELECT = `
  SELECT i.id, i.inspection_code, i.property_id, i.inspection_type, i.status, i.scheduled_for,
         i.inspector_user_id, u.full_name AS inspector_name, i.reminder_due_at, i.started_at,
         i.submitted_at, i.cancelled_at, i.cancel_reason, i.overall_score::float8 AS overall_score,
         i.score_formula_version, i.version,
         COALESCE((SELECT json_agg(json_build_object(
                     'area', it.area, 'condition', it.condition, 'score', it.score,
                     'notes', it.notes, 'ratedAt', it.rated_at))
                     FROM operations.inspection_items it WHERE it.inspection_id = i.id), '[]') AS items
    FROM operations.inspections i
    JOIN identity.users u ON u.id = i.inspector_user_id`;

/** PostgreSQL adapter for inspections, their items, amendments, and photos. Parameterised throughout. */
@Injectable()
export class PgInspectionRepository implements InspectionRepository {
  constructor(private readonly db: DatabaseService) {}

  async createInspection(input: NewInspection): Promise<void> {
    await this.db.transaction(async (client: PoolClient) => {
      await client.query(
        `INSERT INTO operations.inspections
           (id, inspection_code, property_id, inspection_type, status, scheduled_for, reminder_due_at, inspector_user_id)
         VALUES ($1, $2, $3, $4, 'SCHEDULED', $5, $6, $7)`,
        [
          input.id,
          input.code,
          input.propertyId,
          input.type,
          input.scheduledFor,
          input.reminderDueAt,
          input.inspectorUserId,
        ],
      );
      await client.query(
        `INSERT INTO operations.inspection_items (inspection_id, area)
         SELECT $1, unnest($2::text[])`,
        [input.id, [...INSPECTION_AREAS]],
      );
    });
  }

  async findInspection(inspectionId: string): Promise<InspectionView | null> {
    const result = await this.db.pool.query<InspectionRow>(
      `${INSPECTION_SELECT} WHERE i.id = $1`,
      [inspectionId],
    );
    return result.rows[0] ? toView(result.rows[0]) : null;
  }

  async listForProperty(propertyId: string): Promise<InspectionView[]> {
    const result = await this.db.pool.query<InspectionRow>(
      `${INSPECTION_SELECT} WHERE i.property_id = $1 ORDER BY i.scheduled_for DESC`,
      [propertyId],
    );
    return result.rows.map(toView);
  }

  async hasOpenInspection(propertyId: string): Promise<boolean> {
    const result = await this.db.pool.query(
      `SELECT 1 FROM operations.inspections WHERE property_id = $1 AND status IN ('SCHEDULED', 'IN_PROGRESS')`,
      [propertyId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async transition(
    input: Parameters<InspectionRepository['transition']>[0],
  ): Promise<boolean> {
    const setScore = input.overallScore !== undefined;
    const result = await this.db.pool.query(
      `UPDATE operations.inspections
          SET status = $4,
              started_at = COALESCE($5, started_at),
              submitted_at = COALESCE($6, submitted_at),
              cancelled_at = COALESCE($7, cancelled_at),
              cancel_reason = COALESCE($8, cancel_reason),
              overall_score = CASE WHEN $9::boolean THEN $10::numeric ELSE overall_score END,
              score_formula_version = CASE WHEN $9::boolean THEN $11::smallint ELSE score_formula_version END,
              version = version + 1,
              updated_at = now()
        WHERE id = $1 AND version = $2 AND status = ANY($3::text[])
        RETURNING id`,
      [
        input.inspectionId,
        input.expectedVersion,
        input.from,
        input.to,
        input.startedAt ?? null,
        input.submittedAt ?? null,
        input.cancelledAt ?? null,
        input.cancelReason ?? null,
        setScore,
        setScore ? (input.overallScore ?? null) : null,
        setScore ? (input.scoreFormulaVersion ?? null) : null,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async rateItem(
    input: Parameters<InspectionRepository['rateItem']>[0],
  ): Promise<void> {
    await this.db.pool.query(
      `UPDATE operations.inspection_items
          SET condition = $3, score = $4, notes = $5, rated_by_user_id = $6, rated_at = now(), updated_at = now()
        WHERE inspection_id = $1 AND area = $2`,
      [
        input.inspectionId,
        input.area,
        input.condition,
        input.score,
        input.notes,
        input.ratedByUserId,
      ],
    );
  }

  async setOverallScore(
    inspectionId: string,
    overallScore: number | null,
  ): Promise<void> {
    await this.db.pool.query(
      `UPDATE operations.inspections SET overall_score = $2::numeric, version = version + 1, updated_at = now() WHERE id = $1`,
      [inspectionId, overallScore],
    );
  }

  async insertAmendment(
    input: Parameters<InspectionRepository['insertAmendment']>[0],
  ): Promise<void> {
    await this.db.pool.query(
      `INSERT INTO operations.inspection_amendments
         (inspection_id, inspection_item_id, amended_by_user_id, reason, old_values, new_values)
       VALUES ($1,
               (SELECT id FROM operations.inspection_items WHERE inspection_id = $1 AND area = $2::text),
               $3, $4, $5::jsonb, $6::jsonb)`,
      [
        input.inspectionId,
        input.itemArea,
        input.amendedByUserId,
        input.reason,
        JSON.stringify(input.oldValues),
        JSON.stringify(input.newValues),
      ],
    );
  }

  async listAmendments(inspectionId: string): Promise<AmendmentView[]> {
    const result = await this.db.pool.query<{
      id: string;
      area: InspectionArea | null;
      amended_by_user_id: string;
      amended_at: Date;
      reason: string;
      old_values: unknown;
      new_values: unknown;
    }>(
      `SELECT a.id, it.area, a.amended_by_user_id, a.amended_at, a.reason, a.old_values, a.new_values
         FROM operations.inspection_amendments a
         LEFT JOIN operations.inspection_items it ON it.id = a.inspection_item_id
        WHERE a.inspection_id = $1
        ORDER BY a.amended_at, a.id`,
      [inspectionId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      itemArea: row.area,
      amendedByUserId: row.amended_by_user_id,
      amendedAt: row.amended_at.toISOString(),
      reason: row.reason,
      oldValues: row.old_values,
      newValues: row.new_values,
    }));
  }

  async insertPhoto(
    input: Parameters<InspectionRepository['insertPhoto']>[0],
  ): Promise<void> {
    await this.db.transaction(async (client: PoolClient) => {
      await client.query(
        `INSERT INTO documents.file_objects
           (id, bucket, storage_key, kind, category, original_filename, mime_type, size_bytes, sha256,
            status, scan_status, uploaded_by_user_id, inspection_id)
         VALUES ($1, $2, $3, 'IMAGE', 'INSPECTION_MEDIA', $4, $5, $6, $7, 'SCANNING', 'PENDING', $8, $9)`,
        [
          input.fileId,
          INSPECTION_BUCKET,
          input.storageKey,
          input.originalFilename,
          input.mimeType,
          input.sizeBytes,
          input.sha256,
          input.uploadedByUserId,
          input.inspectionId,
        ],
      );
      await client.query(
        `INSERT INTO operations.inspection_media (inspection_item_id, file_id, sort_order)
         SELECT it.id, $3,
                (SELECT count(*)::smallint FROM operations.inspection_media m WHERE m.inspection_item_id = it.id)
           FROM operations.inspection_items it
          WHERE it.inspection_id = $1 AND it.area = $2`,
        [input.inspectionId, input.area, input.fileId],
      );
    });
  }

  async setPhotoScan(
    fileId: string,
    result: {
      status: 'SCANNING' | 'AVAILABLE' | 'QUARANTINED';
      scanStatus: 'PENDING' | 'CLEAN' | 'INFECTED' | 'ERROR';
      mimeType: string;
    },
  ): Promise<void> {
    const decided =
      result.scanStatus === 'CLEAN' || result.scanStatus === 'INFECTED';
    await this.db.pool.query(
      `UPDATE documents.file_objects
          SET status = $2, scan_status = $3, mime_type = $4,
              scanned_at = CASE WHEN $5::boolean THEN now() ELSE scanned_at END, updated_at = now()
        WHERE id = $1 AND status = 'SCANNING'`,
      [fileId, result.status, result.scanStatus, result.mimeType, decided],
    );
  }

  async listPhotos(inspectionId: string): Promise<PhotoView[]> {
    const result = await this.db.pool.query<{
      file_id: string;
      area: InspectionArea;
      status: PhotoView['status'];
      scan_status: PhotoView['scanStatus'];
      mime_type: string | null;
      size_bytes: string;
      created_at: Date;
    }>(
      `SELECT im.file_id, it.area, f.status, f.scan_status, f.mime_type, f.size_bytes::text AS size_bytes, f.created_at
         FROM operations.inspection_media im
         JOIN operations.inspection_items it ON it.id = im.inspection_item_id
         JOIN documents.file_objects f ON f.id = im.file_id
        WHERE it.inspection_id = $1 AND f.deleted_at IS NULL
        ORDER BY it.area, im.sort_order, f.created_at`,
      [inspectionId],
    );
    return result.rows.map((row) => ({
      fileId: row.file_id,
      area: row.area,
      status: row.status,
      scanStatus: row.scan_status,
      mimeType: row.mime_type,
      sizeBytes: Number(row.size_bytes),
      createdAt: row.created_at.toISOString(),
    }));
  }

  async findPhoto(fileId: string): Promise<{
    storageKey: string;
    status: string;
    inspectionId: string;
  } | null> {
    const result = await this.db.pool.query<{
      storage_key: string;
      status: string;
      inspection_id: string;
    }>(
      `SELECT storage_key, status, inspection_id FROM documents.file_objects
        WHERE id = $1 AND category = 'INSPECTION_MEDIA' AND inspection_id IS NOT NULL AND deleted_at IS NULL`,
      [fileId],
    );
    const row = result.rows[0];
    return row
      ? {
          storageKey: row.storage_key,
          status: row.status,
          inspectionId: row.inspection_id,
        }
      : null;
  }

  async listOverdue(agentUserId: string | null): Promise<OverdueView[]> {
    const result = await this.db.pool.query<{
      property_id: string;
      property_name: string;
      property_code: string;
      inspection_interval_months: number;
      last_at: Date | null;
      agent_user_id: string;
    }>(
      `SELECT p.id AS property_id, p.name AS property_name, p.property_code, p.inspection_interval_months,
              last.last_at, aa.agent_user_id
         FROM property.properties p
         JOIN property.property_agent_assignments aa
           ON aa.property_id = p.id AND aa.status = 'ACTIVE' AND ($1::uuid IS NULL OR aa.agent_user_id = $1::uuid)
         LEFT JOIN LATERAL (
           SELECT max(i.submitted_at) AS last_at
             FROM operations.inspections i
            WHERE i.property_id = p.id AND i.inspection_type IN ('INITIAL', 'ROUTINE')
              AND i.status IN ('SUBMITTED', 'COMPLETED')
         ) last ON true
        WHERE p.deleted_at IS NULL
          AND p.inspection_interval_months IS NOT NULL
          AND p.status IN ('READY_FOR_REVIEW', 'PUBLISHED', 'OCCUPIED', 'MAINTENANCE')
          AND (last.last_at IS NULL OR last.last_at + make_interval(months => p.inspection_interval_months) < now())
        ORDER BY last.last_at NULLS FIRST, p.name`,
      [agentUserId],
    );
    return result.rows.map((row) => ({
      propertyId: row.property_id,
      propertyName: row.property_name,
      propertyCode: row.property_code,
      intervalMonths: row.inspection_interval_months,
      lastInspectionAt: row.last_at ? row.last_at.toISOString() : null,
      agentUserId: row.agent_user_id,
    }));
  }
}

function toView(row: InspectionRow): InspectionView {
  const order = new Map(INSPECTION_AREAS.map((area, index) => [area, index]));
  const items: ItemView[] = [...row.items]
    .sort((a, b) => (order.get(a.area) ?? 0) - (order.get(b.area) ?? 0))
    .map((item) => ({ ...item }));
  return {
    id: row.id,
    inspectionCode: row.inspection_code,
    propertyId: row.property_id,
    inspectionType: row.inspection_type,
    status: row.status,
    scheduledFor: row.scheduled_for.toISOString(),
    inspectorUserId: row.inspector_user_id,
    inspectorName: row.inspector_name,
    reminderDueAt: row.reminder_due_at
      ? row.reminder_due_at.toISOString()
      : null,
    startedAt: row.started_at ? row.started_at.toISOString() : null,
    submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
    cancelledAt: row.cancelled_at ? row.cancelled_at.toISOString() : null,
    cancelReason: row.cancel_reason,
    overallScore: row.overall_score === null ? null : Number(row.overall_score),
    scoreFormulaVersion: row.score_formula_version,
    version: row.version,
    items,
  };
}
