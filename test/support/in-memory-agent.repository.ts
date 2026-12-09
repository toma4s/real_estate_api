import { randomUUID } from 'node:crypto';
import type { AgentCandidate } from '../../src/modules/agents/domain/assignment-ranking.js';
import type {
  ActiveRule,
  AgentAvailability,
  AgentProfileRepository,
  AgentProfileView,
  AgentProfileWrite,
  AssignmentRepository,
  AssignmentView,
  CommitAssignmentInput,
  CommitResult,
  DecisionView,
  PropertySubjectRecord,
  UnassignedDecisionInput,
  UnassignedItem,
} from '../../src/modules/agents/ports/agent.repository.js';
import { AppError } from '../../src/common/errors/app-error.js';
import type { InMemoryStore, StoredProfile } from './in-memory-store.js';

/** In-memory agent profile and assignment repository over a shared InMemoryStore. */
export class InMemoryAgentRepository
  implements AgentProfileRepository, AssignmentRepository
{
  constructor(private readonly store: InMemoryStore) {}

  // --- Profiles -------------------------------------------------------------

  async listProfiles(filter: {
    availability?: AgentAvailability;
  }): Promise<AgentProfileView[]> {
    return [...this.store.profiles.values()]
      .filter(
        (p) => !filter.availability || p.availability === filter.availability,
      )
      .map((p) => this.toProfile(p));
  }

  async findProfile(userId: string): Promise<AgentProfileView | null> {
    const profile = this.store.profiles.get(userId);
    return profile ? this.toProfile(profile) : null;
  }

  async userHasRole(userId: string, role: 'AGENT'): Promise<boolean> {
    return this.store.users.get(userId)?.roles.has(role) ?? false;
  }

  async insertProfile(
    userId: string,
    organizationId: string,
    write: AgentProfileWrite,
  ): Promise<AgentProfileView> {
    this.store.profiles.set(userId, {
      userId,
      organizationId,
      availability: write.availability,
      capacityProperties: write.capacityProperties,
      capacityTenants: write.capacityTenants,
      homeCityId: write.homeCityId,
      isSupervisor: false,
      lastAssignedAt: null,
      version: 1,
      specialties: [...write.specialties],
    });
    return this.toProfile(this.store.profiles.get(userId) as StoredProfile);
  }

  async updateProfile(
    userId: string,
    write: AgentProfileWrite,
    expectedVersion: number,
  ): Promise<AgentProfileView | null> {
    const profile = this.store.profiles.get(userId);
    if (!profile || profile.version !== expectedVersion) return null;
    Object.assign(profile, {
      availability: write.availability,
      capacityProperties: write.capacityProperties,
      capacityTenants: write.capacityTenants,
      homeCityId: write.homeCityId,
      specialties: [...write.specialties],
      version: profile.version + 1,
    });
    return this.toProfile(profile);
  }

  async findActiveRule(): Promise<ActiveRule | null> {
    return this.store.rule;
  }

  async listCandidates(): Promise<AgentCandidate[]> {
    return [...this.store.profiles.values()].map((p) => {
      const city = p.homeCityId
        ? this.store.cities.get(p.homeCityId)
        : undefined;
      return {
        userId: p.userId,
        fullName: this.store.users.get(p.userId)?.fullName ?? '',
        availability: p.availability,
        capacityProperties: p.capacityProperties,
        homeCityId: p.homeCityId,
        homeRegionId: city?.regionId ?? null,
        specialties: [...p.specialties],
        activePropertyLoad: this.store.loadOf(p.userId),
        lastAssignedAt: p.lastAssignedAt,
      };
    });
  }

  // --- Assignments ----------------------------------------------------------

  async findPropertySubject(
    propertyId: string,
  ): Promise<PropertySubjectRecord | null> {
    const stored = this.store.properties.get(propertyId);
    if (!stored) return null;
    const city = stored.view.cityId
      ? this.store.cities.get(stored.view.cityId)
      : undefined;
    return {
      propertyId,
      cityId: stored.view.cityId || null,
      regionId: city?.regionId ?? null,
      propertyType: stored.view.propertyType,
      deleted: stored.deleted,
    };
  }

  async commitAssignment(input: CommitAssignmentInput): Promise<CommitResult> {
    const profile = this.store.profiles.get(input.agentUserId);
    if (!profile)
      throw new AppError(
        422,
        'AGENT_NOT_FOUND',
        'The selected user has no agent profile.',
      );

    if (input.enforceCapacity) {
      if (profile.availability !== 'AVAILABLE') return { status: 'RETRY' };
      if (this.store.loadOf(input.agentUserId) >= profile.capacityProperties)
        return { status: 'RETRY' };
    } else if (profile.availability === 'INACTIVE') {
      throw new AppError(
        422,
        'AGENT_UNAVAILABLE',
        'This agent is inactive and cannot be assigned.',
      );
    }

    if (
      this.store.decisions.some(
        (d) => d.idempotencyKey === input.idempotencyKey,
      )
    ) {
      throw Object.assign(new Error('duplicate key'), { code: '23505' });
    }

    const decisionId = randomUUID();
    this.store.decisions.push({
      id: decisionId,
      propertyId: input.propertyId,
      trigger: input.trigger,
      mode: input.mode,
      ruleId: input.ruleId,
      outcome: 'ASSIGNED',
      chosenAgentUserId: input.agentUserId,
      candidates: input.candidates,
      reason: input.reason,
      decidedByUserId: input.decidedByUserId,
      decidedAt: new Date(),
      idempotencyKey: input.idempotencyKey,
    });

    const now = new Date();
    for (const assignment of this.store.assignments) {
      if (
        assignment.propertyId === input.propertyId &&
        assignment.status === 'ACTIVE'
      ) {
        assignment.status = 'ENDED';
        assignment.endedAt = now;
        assignment.endedReason = 'REASSIGNED';
      }
    }
    const assignmentId = randomUUID();
    this.store.assignments.push({
      id: assignmentId,
      propertyId: input.propertyId,
      agentUserId: input.agentUserId,
      status: 'ACTIVE',
      mode: input.mode,
      decisionId,
      reason: input.reason,
      startedAt: now,
      endedAt: null,
      endedReason: null,
    });
    profile.lastAssignedAt = now;
    return { status: 'ASSIGNED', assignmentId, decisionId };
  }

  async recordUnassigned(input: UnassignedDecisionInput): Promise<string> {
    const id = randomUUID();
    this.store.decisions.push({
      id,
      propertyId: input.propertyId,
      trigger: input.trigger,
      mode: input.mode,
      ruleId: input.ruleId,
      outcome: 'UNASSIGNED',
      chosenAgentUserId: null,
      candidates: input.candidates,
      reason: input.reason,
      decidedByUserId: input.decidedByUserId,
      decidedAt: new Date(),
      idempotencyKey: input.idempotencyKey,
    });
    return id;
  }

  async findDecision(decisionId: string): Promise<DecisionView | null> {
    const row = this.store.decisions.find((d) => d.id === decisionId);
    return row ? this.store.toDecisionView(row) : null;
  }

  async findActiveAssignment(
    propertyId: string,
  ): Promise<AssignmentView | null> {
    const row = this.store.assignments.find(
      (a) => a.propertyId === propertyId && a.status === 'ACTIVE',
    );
    return row ? this.store.toAssignmentView(row) : null;
  }

  async findAssignment(assignmentId: string): Promise<AssignmentView | null> {
    const row = this.store.assignments.find((a) => a.id === assignmentId);
    return row ? this.store.toAssignmentView(row) : null;
  }

  async endAssignment(
    assignmentId: string,
    decidedByUserId: string,
    reason: string,
  ): Promise<AssignmentView | null> {
    const row = this.store.assignments.find(
      (a) => a.id === assignmentId && a.status === 'ACTIVE',
    );
    if (!row) return null;
    row.status = 'ENDED';
    row.endedAt = new Date();
    row.endedReason = 'REASSIGNED';
    this.store.decisions.push({
      id: randomUUID(),
      propertyId: row.propertyId,
      trigger: 'MANUAL',
      mode: 'MANUAL',
      ruleId: null,
      outcome: 'UNASSIGNED',
      chosenAgentUserId: null,
      candidates: [],
      reason,
      decidedByUserId,
      decidedAt: new Date(),
      idempotencyKey: `end:${assignmentId}`,
    });
    return this.store.toAssignmentView(row);
  }

  async listAgentAssignments(
    agentUserId: string,
    status: 'ACTIVE' | 'ENDED' | 'ALL',
  ): Promise<AssignmentView[]> {
    return this.store.assignments
      .filter(
        (a) =>
          a.agentUserId === agentUserId &&
          (status === 'ALL' || a.status === status),
      )
      .map((a) => this.store.toAssignmentView(a));
  }

  async listUnassigned(): Promise<UnassignedItem[]> {
    const items: UnassignedItem[] = [];
    for (const [propertyId, stored] of this.store.properties) {
      if (stored.deleted) continue;
      if (
        this.store.assignments.some(
          (a) => a.propertyId === propertyId && a.status === 'ACTIVE',
        )
      )
        continue;
      const last = this.store.decisions
        .filter((d) => d.propertyId === propertyId)
        .sort((a, b) => b.decidedAt.getTime() - a.decidedAt.getTime())[0];
      items.push({
        propertyId,
        propertyCode: stored.view.propertyCode,
        propertyName: stored.view.name,
        city: stored.view.city,
        propertyType: stored.view.propertyType,
        status: stored.view.status,
        lastReason: last?.reason ?? null,
        lastDecisionId: last?.id ?? null,
        lastDecidedAt: last ? last.decidedAt.toISOString() : null,
      });
    }
    return items;
  }

  private toProfile(profile: StoredProfile): AgentProfileView {
    const load = this.store.loadOf(profile.userId);
    return {
      userId: profile.userId,
      fullName: this.store.users.get(profile.userId)?.fullName ?? '',
      organizationId: profile.organizationId,
      availability: profile.availability,
      capacityProperties: profile.capacityProperties,
      capacityTenants: profile.capacityTenants,
      homeCityId: profile.homeCityId,
      homeCityName: profile.homeCityId
        ? (this.store.cities.get(profile.homeCityId)?.name ?? null)
        : null,
      specialties: [...profile.specialties],
      isSupervisor: profile.isSupervisor,
      activePropertyLoad: load,
      lastAssignedAt: profile.lastAssignedAt
        ? profile.lastAssignedAt.toISOString()
        : null,
      version: profile.version,
    };
  }
}
