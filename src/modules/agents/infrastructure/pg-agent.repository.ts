import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { AppError } from '../../../common/errors/app-error.js';
import { DatabaseService } from '../../../database/database.service.js';
import type { PropertyType } from '../../properties/domain/property.model.js';
import type { AgentCandidate } from '../domain/assignment-ranking.js';
import {
  ActiveRule,
  AgentAvailability,
  AgentProfileRepository,
  AgentProfileView,
  AgentProfileWrite,
  AssignmentRepository,
  AssignmentView,
  CommitAssignmentInput,
  PropertySubjectRecord,
  CommitResult,
  DecisionView,
  UnassignedDecisionInput,
  UnassignedItem,
} from '../ports/agent.repository.js';

interface ProfileRow {
  user_id: string;
  full_name: string;
  organization_id: string;
  availability: AgentAvailability;
  capacity_properties: number;
  capacity_tenants: number;
  home_city_id: string | null;
  home_city_name: string | null;
  home_region_id: string | null;
  is_supervisor: boolean;
  last_assigned_at: Date | null;
  version: number;
  specialties: PropertyType[];
  active_load: number;
}

interface AssignmentRow {
  id: string;
  property_id: string;
  property_name: string;
  agent_user_id: string;
  agent_name: string;
  status: 'ACTIVE' | 'ENDED';
  mode: 'AUTO' | 'MANUAL';
  decision_id: string | null;
  reason: string | null;
  started_at: Date;
  ended_at: Date | null;
  ended_reason: string | null;
}

const PROFILE_SELECT = `
  SELECT ap.user_id,
         u.full_name,
         ap.organization_id,
         ap.availability,
         ap.capacity_properties,
         ap.capacity_tenants,
         ap.home_city_id,
         c.name AS home_city_name,
         c.region_id AS home_region_id,
         ap.is_supervisor,
         ap.last_assigned_at,
         ap.version,
         COALESCE((SELECT array_agg(s.property_type ORDER BY s.property_type)
                     FROM identity.agent_specialties s
                    WHERE s.agent_user_id = ap.user_id), '{}'::text[]) AS specialties,
         (SELECT count(*)::int
            FROM property.property_agent_assignments a
           WHERE a.agent_user_id = ap.user_id AND a.status = 'ACTIVE') AS active_load
    FROM identity.agent_profiles ap
    JOIN identity.users u ON u.id = ap.user_id
    LEFT JOIN property.cities c ON c.id = ap.home_city_id`;

const ASSIGNMENT_SELECT = `
  SELECT a.id,
         a.property_id,
         p.name AS property_name,
         a.agent_user_id,
         u.full_name AS agent_name,
         a.status,
         a.mode,
         a.decision_id,
         a.reason,
         a.started_at,
         a.ended_at,
         a.ended_reason
    FROM property.property_agent_assignments a
    JOIN property.properties p ON p.id = a.property_id
    JOIN identity.users u ON u.id = a.agent_user_id`;

/**
 * PostgreSQL adapter for the agent and assignment ports. Every statement is parameterised.
 * Writes that must stay consistent run inside one transaction.
 */
@Injectable()
export class PgAgentRepository
  implements AgentProfileRepository, AssignmentRepository
{
  constructor(private readonly db: DatabaseService) {}

  // --- Profiles -------------------------------------------------------------

  async listProfiles(filter: {
    availability?: AgentAvailability;
  }): Promise<AgentProfileView[]> {
    const result = await this.db.pool.query<ProfileRow>(
      `${PROFILE_SELECT}
        WHERE ($1::text IS NULL OR ap.availability = $1)
        ORDER BY u.full_name, ap.user_id`,
      [filter.availability ?? null],
    );
    return result.rows.map(toProfile);
  }

  async findProfile(userId: string): Promise<AgentProfileView | null> {
    const result = await this.db.pool.query<ProfileRow>(
      `${PROFILE_SELECT} WHERE ap.user_id = $1`,
      [userId],
    );
    return result.rows[0] ? toProfile(result.rows[0]) : null;
  }

  async userHasRole(userId: string, role: 'AGENT'): Promise<boolean> {
    const result = await this.db.pool.query(
      `SELECT 1 FROM identity.user_roles
        WHERE user_id = $1 AND role_code = $2 AND revoked_at IS NULL`,
      [userId, role],
    );
    return (result.rowCount ?? 0) > 0;
  }

  async insertProfile(
    userId: string,
    organizationId: string,
    write: AgentProfileWrite,
  ): Promise<AgentProfileView> {
    await this.db.transaction(async (client) => {
      await client.query(
        `INSERT INTO identity.agent_profiles
           (user_id, organization_id, availability, capacity_properties, capacity_tenants, home_city_id)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [
          userId,
          organizationId,
          write.availability,
          write.capacityProperties,
          write.capacityTenants,
          write.homeCityId,
        ],
      );
      await replaceSpecialties(client, userId, write.specialties);
    });
    const created = await this.findProfile(userId);
    if (!created) throw new Error('Agent profile disappeared after insert');
    return created;
  }

  async updateProfile(
    userId: string,
    write: AgentProfileWrite,
    expectedVersion: number,
  ): Promise<AgentProfileView | null> {
    const updated = await this.db.transaction(async (client) => {
      const result = await client.query(
        `UPDATE identity.agent_profiles
            SET availability = $3,
                capacity_properties = $4,
                capacity_tenants = $5,
                home_city_id = $6,
                version = version + 1,
                updated_at = now()
          WHERE user_id = $1 AND version = $2
          RETURNING user_id`,
        [
          userId,
          expectedVersion,
          write.availability,
          write.capacityProperties,
          write.capacityTenants,
          write.homeCityId,
        ],
      );
      if ((result.rowCount ?? 0) === 0) return false;
      await replaceSpecialties(client, userId, write.specialties);
      return true;
    });
    return updated ? this.findProfile(userId) : null;
  }

  async findActiveRule(): Promise<ActiveRule | null> {
    const result = await this.db.pool.query<{
      id: string;
      version: number;
      weights: ActiveRule['weights'];
    }>(
      `SELECT id, version, weights FROM platform.assignment_rules WHERE status = 'ACTIVE'`,
    );
    const row = result.rows[0];
    return row
      ? { id: row.id, version: row.version, weights: row.weights }
      : null;
  }

  async listCandidates(): Promise<AgentCandidate[]> {
    const result = await this.db.pool.query<ProfileRow>(
      `${PROFILE_SELECT} ORDER BY ap.user_id`,
    );
    return result.rows.map((row) => ({
      userId: row.user_id,
      fullName: row.full_name,
      availability: row.availability,
      capacityProperties: row.capacity_properties,
      homeCityId: row.home_city_id,
      homeRegionId: row.home_region_id,
      specialties: row.specialties,
      activePropertyLoad: row.active_load,
      lastAssignedAt: row.last_assigned_at,
    }));
  }

  // --- Assignments ----------------------------------------------------------

  async findPropertySubject(
    propertyId: string,
  ): Promise<PropertySubjectRecord | null> {
    const result = await this.db.pool.query<{
      id: string;
      city_id: string | null;
      region_id: string | null;
      property_type: PropertyType;
      deleted_at: Date | null;
    }>(
      `SELECT p.id, p.city_id, c.region_id, p.property_type, p.deleted_at
         FROM property.properties p
         LEFT JOIN property.cities c ON c.id = p.city_id
        WHERE p.id = $1`,
      [propertyId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      propertyId: row.id,
      cityId: row.city_id,
      regionId: row.region_id,
      propertyType: row.property_type,
      deleted: row.deleted_at !== null,
    };
  }

  async commitAssignment(input: CommitAssignmentInput): Promise<CommitResult> {
    return this.db.transaction(async (client) => {
      // Lock the agent first. Concurrent assignments to the same agent queue behind this row.
      const profile = await client.query<{
        availability: AgentAvailability;
        capacity_properties: number;
      }>(
        `SELECT availability, capacity_properties
           FROM identity.agent_profiles
          WHERE user_id = $1
            FOR UPDATE`,
        [input.agentUserId],
      );
      const row = profile.rows[0];
      if (!row)
        throw new AppError(
          422,
          'AGENT_NOT_FOUND',
          'The selected user has no agent profile.',
        );

      if (input.enforceCapacity) {
        if (row.availability !== 'AVAILABLE') return { status: 'RETRY' };
        const load = await client.query<{ load: number }>(
          `SELECT count(*)::int AS load
             FROM property.property_agent_assignments
            WHERE agent_user_id = $1 AND status = 'ACTIVE'`,
          [input.agentUserId],
        );
        if ((load.rows[0]?.load ?? 0) >= row.capacity_properties)
          return { status: 'RETRY' };
      } else if (row.availability === 'INACTIVE') {
        throw new AppError(
          422,
          'AGENT_UNAVAILABLE',
          'This agent is inactive and cannot be assigned.',
        );
      }

      const decision = await client.query<{ id: string }>(
        `INSERT INTO platform.assignment_decisions
           (subject_type, subject_id, trigger, mode, rule_id, outcome, chosen_agent_user_id,
            candidates, reason, decided_by_user_id, idempotency_key)
         VALUES ('PROPERTY', $1, $2, $3, $4, 'ASSIGNED', $5, $6::jsonb, $7, $8, $9)
         RETURNING id`,
        [
          input.propertyId,
          input.trigger,
          input.mode,
          input.ruleId,
          input.agentUserId,
          JSON.stringify(input.candidates),
          input.reason,
          input.decidedByUserId,
          input.idempotencyKey,
        ],
      );
      const decisionId = decision.rows[0]?.id as string;

      // A manual override ends the current assignment, so the one-active-agent index stays satisfied.
      await client.query(
        `UPDATE property.property_agent_assignments
            SET status = 'ENDED', ended_at = now(), ended_reason = 'REASSIGNED'
          WHERE property_id = $1 AND status = 'ACTIVE'`,
        [input.propertyId],
      );

      const assignment = await client.query<{ id: string }>(
        `INSERT INTO property.property_agent_assignments
           (property_id, agent_user_id, status, mode, decision_id, reason)
         VALUES ($1, $2, 'ACTIVE', $3, $4, $5)
         RETURNING id`,
        [
          input.propertyId,
          input.agentUserId,
          input.mode,
          decisionId,
          input.reason,
        ],
      );

      await client.query(
        `UPDATE identity.agent_profiles SET last_assigned_at = now(), updated_at = now() WHERE user_id = $1`,
        [input.agentUserId],
      );

      return {
        status: 'ASSIGNED',
        assignmentId: assignment.rows[0]?.id as string,
        decisionId,
      };
    });
  }

  async recordUnassigned(input: UnassignedDecisionInput): Promise<string> {
    const result = await this.db.pool.query<{ id: string }>(
      `INSERT INTO platform.assignment_decisions
         (subject_type, subject_id, trigger, mode, rule_id, outcome, chosen_agent_user_id,
          candidates, reason, decided_by_user_id, idempotency_key)
       VALUES ('PROPERTY', $1, $2, $3, $4, 'UNASSIGNED', NULL, $5::jsonb, $6, $7, $8)
       RETURNING id`,
      [
        input.propertyId,
        input.trigger,
        input.mode,
        input.ruleId,
        JSON.stringify(input.candidates),
        input.reason,
        input.decidedByUserId,
        input.idempotencyKey,
      ],
    );
    return result.rows[0]?.id as string;
  }

  async findDecision(decisionId: string): Promise<DecisionView | null> {
    const result = await this.db.pool.query<{
      id: string;
      subject_id: string;
      trigger: string;
      mode: 'AUTO' | 'MANUAL';
      outcome: 'ASSIGNED' | 'UNASSIGNED';
      chosen_agent_user_id: string | null;
      reason: string | null;
      candidates: unknown;
      decided_by_user_id: string | null;
      decided_at: Date;
    }>(
      `SELECT id, subject_id, trigger, mode, outcome, chosen_agent_user_id, reason, candidates,
              decided_by_user_id, decided_at
         FROM platform.assignment_decisions
        WHERE id = $1 AND subject_type = 'PROPERTY'`,
      [decisionId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      propertyId: row.subject_id,
      trigger: row.trigger,
      mode: row.mode,
      outcome: row.outcome,
      chosenAgentUserId: row.chosen_agent_user_id,
      reason: row.reason,
      candidates: row.candidates,
      decidedByUserId: row.decided_by_user_id,
      decidedAt: row.decided_at.toISOString(),
    };
  }

  async findActiveAssignment(
    propertyId: string,
  ): Promise<AssignmentView | null> {
    const result = await this.db.pool.query<AssignmentRow>(
      `${ASSIGNMENT_SELECT} WHERE a.property_id = $1 AND a.status = 'ACTIVE'`,
      [propertyId],
    );
    return result.rows[0] ? toAssignment(result.rows[0]) : null;
  }

  async findAssignment(assignmentId: string): Promise<AssignmentView | null> {
    const result = await this.db.pool.query<AssignmentRow>(
      `${ASSIGNMENT_SELECT} WHERE a.id = $1`,
      [assignmentId],
    );
    return result.rows[0] ? toAssignment(result.rows[0]) : null;
  }

  async endAssignment(
    assignmentId: string,
    decidedByUserId: string,
    reason: string,
  ): Promise<AssignmentView | null> {
    const ended = await this.db.transaction(async (client) => {
      const result = await client.query<{
        property_id: string;
        agent_user_id: string;
      }>(
        `UPDATE property.property_agent_assignments
            SET status = 'ENDED', ended_at = now(), ended_reason = 'REASSIGNED'
          WHERE id = $1 AND status = 'ACTIVE'
          RETURNING property_id, agent_user_id`,
        [assignmentId],
      );
      const row = result.rows[0];
      if (!row) return false;
      await client.query(
        `INSERT INTO platform.assignment_decisions
           (subject_type, subject_id, trigger, mode, rule_id, outcome, chosen_agent_user_id,
            candidates, reason, decided_by_user_id, idempotency_key)
         VALUES ('PROPERTY', $1, 'MANUAL', 'MANUAL', NULL, 'UNASSIGNED', NULL, '[]'::jsonb, $2, $3, $4)`,
        [row.property_id, reason, decidedByUserId, `end:${assignmentId}`],
      );
      return true;
    });
    return ended ? this.findAssignment(assignmentId) : null;
  }

  async listAgentAssignments(
    agentUserId: string,
    status: 'ACTIVE' | 'ENDED' | 'ALL',
  ): Promise<AssignmentView[]> {
    const result = await this.db.pool.query<AssignmentRow>(
      `${ASSIGNMENT_SELECT}
        WHERE a.agent_user_id = $1 AND ($2::text = 'ALL' OR a.status = $2)
        ORDER BY a.started_at DESC`,
      [agentUserId, status],
    );
    return result.rows.map(toAssignment);
  }

  async listUnassigned(): Promise<UnassignedItem[]> {
    const result = await this.db.pool.query<{
      property_id: string;
      property_code: string;
      property_name: string;
      city: string;
      property_type: PropertyType;
      status: string;
      last_reason: string | null;
      last_decision_id: string | null;
      last_decided_at: Date | null;
    }>(
      `SELECT p.id AS property_id,
              p.property_code,
              p.name AS property_name,
              p.city,
              p.property_type,
              p.status,
              d.reason AS last_reason,
              d.id AS last_decision_id,
              d.decided_at AS last_decided_at
         FROM property.properties p
         LEFT JOIN LATERAL (
           SELECT ad.id, ad.reason, ad.decided_at
             FROM platform.assignment_decisions ad
            WHERE ad.subject_type = 'PROPERTY' AND ad.subject_id = p.id
            ORDER BY ad.decided_at DESC
            LIMIT 1
         ) d ON true
        WHERE p.deleted_at IS NULL
          AND NOT EXISTS (
            SELECT 1 FROM property.property_agent_assignments a
             WHERE a.property_id = p.id AND a.status = 'ACTIVE')
        ORDER BY d.decided_at NULLS FIRST, p.created_at`,
    );
    return result.rows.map((row) => ({
      propertyId: row.property_id,
      propertyCode: row.property_code,
      propertyName: row.property_name,
      city: row.city,
      propertyType: row.property_type,
      status: row.status,
      lastReason: row.last_reason,
      lastDecisionId: row.last_decision_id,
      lastDecidedAt: row.last_decided_at
        ? row.last_decided_at.toISOString()
        : null,
    }));
  }
}

async function replaceSpecialties(
  client: PoolClient,
  userId: string,
  specialties: PropertyType[],
): Promise<void> {
  await client.query(
    `DELETE FROM identity.agent_specialties WHERE agent_user_id = $1`,
    [userId],
  );
  if (specialties.length === 0) return;
  await client.query(
    `INSERT INTO identity.agent_specialties (agent_user_id, property_type)
     SELECT $1, unnest($2::text[])`,
    [userId, specialties],
  );
}

function toProfile(row: ProfileRow): AgentProfileView {
  return {
    userId: row.user_id,
    fullName: row.full_name,
    organizationId: row.organization_id,
    availability: row.availability,
    capacityProperties: row.capacity_properties,
    capacityTenants: row.capacity_tenants,
    homeCityId: row.home_city_id,
    homeCityName: row.home_city_name,
    specialties: row.specialties,
    isSupervisor: row.is_supervisor,
    activePropertyLoad: row.active_load,
    lastAssignedAt: row.last_assigned_at
      ? row.last_assigned_at.toISOString()
      : null,
    version: row.version,
  };
}

function toAssignment(row: AssignmentRow): AssignmentView {
  return {
    id: row.id,
    propertyId: row.property_id,
    propertyName: row.property_name,
    agentUserId: row.agent_user_id,
    agentName: row.agent_name,
    status: row.status,
    mode: row.mode,
    decisionId: row.decision_id,
    reason: row.reason,
    startedAt: row.started_at.toISOString(),
    endedAt: row.ended_at ? row.ended_at.toISOString() : null,
    endedReason: row.ended_reason,
  };
}
