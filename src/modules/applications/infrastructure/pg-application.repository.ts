import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service.js';
import type {
  ApplicationStatus,
  EmploymentType,
  Recommendation,
} from '../domain/application-rules.js';
import type {
  ApplicationFilter,
  ApplicationRepository,
  ApplicationSummary,
  ApplicationView,
  HistoryView,
  ReferenceView,
} from '../ports/application.repository.js';

interface ApplicationRow {
  id: string;
  application_code: string;
  property_id: string;
  property_name: string;
  property_code: string;
  property_status: string;
  owner_user_id: string;
  agent_user_id: string | null;
  agent_name: string | null;
  tenant_user_id: string;
  tenant_name: string;
  status: ApplicationStatus;
  desired_move_in: string | null;
  monthly_income: string | null;
  income_currency: string | null;
  employment_type: EmploymentType | null;
  employer_name: string | null;
  submitted_at: Date | null;
  reviewer_user_id: string | null;
  agent_recommendation: Recommendation | null;
  agent_recommendation_notes: string | null;
  reviewed_at: Date | null;
  decided_by_user_id: string | null;
  decision_role: 'OWNER' | 'AGENT' | null;
  decided_at: Date | null;
  decision_reason: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  refs: {
    id: string;
    fullName: string;
    relationship: string;
    phone: string | null;
    email: string | null;
    sortOrder: number;
  }[];
  history: {
    fromStatus: ApplicationStatus | null;
    toStatus: ApplicationStatus;
    changedAt: string;
    changedByUserId: string | null;
    reason: string | null;
  }[];
}

/**
 * The application with its property, the tenant, the property's active agent, the references,
 * and the status history. The aggregate is read in one query so the view is consistent.
 */
const APPLICATION_SELECT = `
  SELECT a.id, a.application_code, a.property_id, p.name AS property_name, p.property_code,
         p.status AS property_status, p.owner_user_id, aa.agent_user_id, ag.full_name AS agent_name,
         a.tenant_user_id, t.full_name AS tenant_name, a.status,
         to_char(a.desired_move_in, 'YYYY-MM-DD') AS desired_move_in,
         a.monthly_income::text AS monthly_income, a.income_currency, a.employment_type, a.employer_name,
         a.submitted_at, a.reviewer_user_id, a.agent_recommendation, a.agent_recommendation_notes,
         a.reviewed_at, a.decided_by_user_id, a.decision_role, a.decided_at, a.decision_reason,
         a.version, a.created_at, a.updated_at,
         COALESCE((SELECT json_agg(json_build_object(
                     'id', r.id, 'fullName', r.full_name, 'relationship', r.relationship,
                     'phone', r.phone, 'email', r.email, 'sortOrder', r.sort_order)
                     ORDER BY r.sort_order)
                     FROM leasing.application_references r WHERE r.application_id = a.id), '[]') AS refs,
         COALESCE((SELECT json_agg(json_build_object(
                     'fromStatus', h.from_status, 'toStatus', h.to_status, 'changedAt', h.changed_at,
                     'changedByUserId', h.changed_by_user_id, 'reason', h.reason)
                     ORDER BY h.changed_at, h.id)
                     FROM leasing.application_status_history h WHERE h.application_id = a.id), '[]') AS history
    FROM leasing.applications a
    JOIN property.properties p ON p.id = a.property_id
    JOIN identity.users t ON t.id = a.tenant_user_id
    LEFT JOIN property.property_agent_assignments aa ON aa.property_id = p.id AND aa.status = 'ACTIVE'
    LEFT JOIN identity.users ag ON ag.id = aa.agent_user_id`;

/** PostgreSQL adapter for tenant applications. Parameterised throughout. */
@Injectable()
export class PgApplicationRepository implements ApplicationRepository {
  constructor(private readonly db: DatabaseService) {}

  async hasActiveApplication(
    propertyId: string,
    tenantUserId: string,
  ): Promise<boolean> {
    const result = await this.db.pool.query(
      `SELECT 1 FROM leasing.applications
        WHERE property_id = $1 AND tenant_user_id = $2 AND deleted_at IS NULL
          AND status IN ('DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED')`,
      [propertyId, tenantUserId],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async createApplication(input: {
    id: string;
    code: string;
    propertyId: string;
    tenantUserId: string;
  }): Promise<void> {
    await this.db.pool.query(
      `INSERT INTO leasing.applications (id, application_code, property_id, tenant_user_id, status)
       VALUES ($1, $2, $3, $4, 'DRAFT')`,
      [input.id, input.code, input.propertyId, input.tenantUserId],
    );
  }

  async findApplication(applicationId: string): Promise<ApplicationView | null> {
    const result = await this.db.pool.query<ApplicationRow>(
      `${APPLICATION_SELECT} WHERE a.id = $1`,
      [applicationId],
    );
    const row = result.rows[0];
    return row ? toView(row) : null;
  }

  async listVisible(
    viewer: { userId: string; admin: boolean },
    filter: ApplicationFilter,
  ): Promise<ApplicationSummary[]> {
    // Mirrors canSeeApplication in domain/application-rules.ts.
    const result = await this.db.pool.query<{
      id: string;
      application_code: string;
      property_id: string;
      property_name: string;
      property_code: string;
      tenant_user_id: string;
      tenant_name: string;
      status: ApplicationStatus;
      monthly_income: string | null;
      income_currency: string | null;
      submitted_at: Date | null;
      updated_at: Date;
      version: number;
    }>(
      `SELECT a.id, a.application_code, a.property_id, p.name AS property_name, p.property_code,
              a.tenant_user_id, t.full_name AS tenant_name, a.status,
              a.monthly_income::text AS monthly_income, a.income_currency,
              a.submitted_at, a.updated_at, a.version
         FROM leasing.applications a
         JOIN property.properties p ON p.id = a.property_id
         JOIN identity.users t ON t.id = a.tenant_user_id
         LEFT JOIN property.property_agent_assignments aa ON aa.property_id = p.id AND aa.status = 'ACTIVE'
        WHERE a.deleted_at IS NULL
          AND ($2::text IS NULL OR a.status = $2::text)
          AND ($3::uuid IS NULL OR a.property_id = $3::uuid)
          AND (
            a.tenant_user_id = $1::uuid
            OR (a.status <> 'DRAFT' AND aa.agent_user_id = $1::uuid)
            OR (a.status IN ('UNDER_REVIEW', 'APPROVED', 'REJECTED') AND p.owner_user_id = $1::uuid)
            OR ($4::boolean AND a.status <> 'DRAFT')
          )
        ORDER BY a.updated_at DESC, a.id`,
      [
        viewer.userId,
        filter.status ?? null,
        filter.propertyId ?? null,
        viewer.admin,
      ],
    );
    return result.rows.map((row) => ({
      id: row.id,
      applicationCode: row.application_code,
      propertyId: row.property_id,
      propertyName: row.property_name,
      propertyCode: row.property_code,
      tenantUserId: row.tenant_user_id,
      tenantName: row.tenant_name,
      status: row.status,
      monthlyIncome: row.monthly_income,
      incomeCurrency: row.income_currency,
      submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
      updatedAt: row.updated_at.toISOString(),
      version: row.version,
    }));
  }

  async updateDetails(
    input: Parameters<ApplicationRepository['updateDetails']>[0],
  ): Promise<boolean> {
    const d = input.details;
    const result = await this.db.pool.query(
      `UPDATE leasing.applications
          SET desired_move_in = $3::date, monthly_income = $4::numeric, income_currency = $5,
              employment_type = $6, employer_name = $7,
              version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2 AND status = 'DRAFT' AND deleted_at IS NULL
        RETURNING id`,
      [
        input.applicationId,
        input.expectedVersion,
        d.desiredMoveIn,
        d.monthlyIncome,
        d.incomeCurrency,
        d.employmentType,
        d.employerName,
      ],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async replaceReferences(
    input: Parameters<ApplicationRepository['replaceReferences']>[0],
  ): Promise<boolean> {
    return this.db.transaction(async (client: PoolClient) => {
      const bumped = await client.query(
        `UPDATE leasing.applications
            SET version = version + 1, updated_at = now()
          WHERE id = $1 AND version = $2 AND status = 'DRAFT' AND deleted_at IS NULL
          RETURNING id`,
        [input.applicationId, input.expectedVersion],
      );
      if ((bumped.rowCount ?? 0) === 0) return false;

      await client.query(
        `DELETE FROM leasing.application_references WHERE application_id = $1`,
        [input.applicationId],
      );
      await client.query(
        `INSERT INTO leasing.application_references
           (application_id, full_name, relationship, phone, email, sort_order)
         SELECT $1::uuid, n.full_name, n.relationship, n.phone, n.email, n.sort_order
           FROM unnest($2::text[], $3::text[], $4::text[], $5::text[], $6::smallint[])
             AS n(full_name, relationship, phone, email, sort_order)`,
        [
          input.applicationId,
          input.items.map((item) => item.fullName),
          input.items.map((item) => item.relationship),
          input.items.map((item) => item.phone),
          input.items.map((item) => item.email),
          input.items.map((_item, index) => index),
        ],
      );
      return true;
    });
  }

  async transition(
    input: Parameters<ApplicationRepository['transition']>[0],
  ): Promise<boolean> {
    return this.db.transaction(async (client: PoolClient) => {
      // Lock the row so the status check and the update see the same state.
      const current = await client.query<{
        status: ApplicationStatus;
        version: number;
      }>(
        `SELECT status, version FROM leasing.applications
          WHERE id = $1 AND deleted_at IS NULL FOR UPDATE`,
        [input.applicationId],
      );
      const row = current.rows[0];
      if (
        !row ||
        row.version !== input.expectedVersion ||
        !input.from.includes(row.status)
      ) {
        return false;
      }

      const review = input.review;
      const decision = input.decision;
      await client.query(
        `UPDATE leasing.applications
            SET status = $2,
                submitted_at = COALESCE($3::timestamptz, submitted_at),
                reviewer_user_id = CASE WHEN $4::boolean THEN $5::uuid ELSE reviewer_user_id END,
                agent_recommendation = CASE WHEN $4::boolean THEN $6::text ELSE agent_recommendation END,
                agent_recommendation_notes = CASE WHEN $4::boolean THEN $7::text ELSE agent_recommendation_notes END,
                reviewed_at = CASE WHEN $4::boolean THEN $8::timestamptz ELSE reviewed_at END,
                decided_by_user_id = CASE WHEN $9::boolean THEN $10::uuid ELSE decided_by_user_id END,
                decision_role = CASE WHEN $9::boolean THEN 'OWNER' ELSE decision_role END,
                decided_at = CASE WHEN $9::boolean THEN $11::timestamptz ELSE decided_at END,
                decision_reason = CASE WHEN $9::boolean THEN $12::text ELSE decision_reason END,
                version = version + 1,
                updated_at = now()
          WHERE id = $1`,
        [
          input.applicationId,
          input.to,
          input.submittedAt ?? null,
          review !== undefined,
          review?.reviewerUserId ?? null,
          review?.recommendation ?? null,
          review?.notes ?? null,
          review?.reviewedAt ?? null,
          decision !== undefined,
          decision?.decidedByUserId ?? null,
          decision?.decidedAt ?? null,
          decision?.decisionReason ?? null,
        ],
      );

      if (row.status !== input.to) {
        await client.query(
          `INSERT INTO leasing.application_status_history
             (application_id, from_status, to_status, changed_by_user_id, reason)
           VALUES ($1, $2, $3, $4, $5)`,
          [
            input.applicationId,
            row.status,
            input.to,
            input.changedByUserId,
            input.reason,
          ],
        );
      }
      return true;
    });
  }
}

function toView(row: ApplicationRow): ApplicationView {
  const refs: ReferenceView[] = row.refs.map((ref) => ({ ...ref }));
  const history: HistoryView[] = row.history.map((entry) => ({
    ...entry,
    changedAt: new Date(entry.changedAt).toISOString(),
  }));
  return {
    id: row.id,
    applicationCode: row.application_code,
    propertyId: row.property_id,
    propertyName: row.property_name,
    propertyCode: row.property_code,
    propertyStatus: row.property_status,
    ownerUserId: row.owner_user_id,
    agentUserId: row.agent_user_id,
    agentName: row.agent_name,
    tenantUserId: row.tenant_user_id,
    tenantName: row.tenant_name,
    status: row.status,
    desiredMoveIn: row.desired_move_in,
    monthlyIncome: row.monthly_income,
    incomeCurrency: row.income_currency,
    employmentType: row.employment_type,
    employerName: row.employer_name,
    submittedAt: row.submitted_at ? row.submitted_at.toISOString() : null,
    reviewerUserId: row.reviewer_user_id,
    agentRecommendation: row.agent_recommendation,
    agentRecommendationNotes: row.agent_recommendation_notes,
    reviewedAt: row.reviewed_at ? row.reviewed_at.toISOString() : null,
    decidedByUserId: row.decided_by_user_id,
    decisionRole: row.decision_role,
    decidedAt: row.decided_at ? row.decided_at.toISOString() : null,
    decisionReason: row.decision_reason,
    version: row.version,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
    references: refs,
    statusHistory: history,
  };
}
