import { Inject, Injectable } from '@nestjs/common';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import {
  AGENT_PROFILE_REPOSITORY,
  ASSIGNMENT_REPOSITORY,
} from '../ports/agent.repository.js';
import type {
  AgentAvailability,
  AgentProfileRepository,
  AgentProfileView,
  AgentProfileWrite,
  AssignmentRepository,
  AssignmentView,
} from '../ports/agent.repository.js';
import type { PropertyType } from '../../properties/domain/property.model.js';

export interface UpdateAgentInput {
  availability?: AgentAvailability;
  capacityProperties?: number;
  capacityTenants?: number;
  homeCityId?: string | null;
  specialties?: PropertyType[];
  version: number;
}

export interface ProvisionAgentInput {
  organizationId: string;
  homeCityId?: string | null;
  availability?: AgentAvailability;
  capacityProperties: number;
  capacityTenants: number;
  specialties: PropertyType[];
}

/** Agent profiles: availability, capacity, coverage, and specialties (PRD Module 3, US-027). */
@Injectable()
export class AgentsService {
  constructor(
    @Inject(AGENT_PROFILE_REPOSITORY)
    private readonly profiles: AgentProfileRepository,
    @Inject(ASSIGNMENT_REPOSITORY)
    private readonly assignments: AssignmentRepository,
  ) {}

  list(filter: {
    availability?: AgentAvailability;
  }): Promise<AgentProfileView[]> {
    return this.profiles.listProfiles(filter);
  }

  async get(agentUserId: string): Promise<AgentProfileView> {
    return this.requireProfile(agentUserId);
  }

  /** Agents change their own availability, capacity, and specialties. Coverage changes are administrator-only. */
  async update(
    actor: Actor,
    agentUserId: string,
    input: UpdateAgentInput,
  ): Promise<AgentProfileView> {
    const isAdmin = actor.roles.includes('ADMIN');
    if (!isAdmin && actor.userId !== agentUserId) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'You can only change your own agent profile.',
      );
    }
    const current = await this.requireProfile(agentUserId);

    const coverageChanged =
      input.homeCityId !== undefined && input.homeCityId !== current.homeCityId;
    if (coverageChanged && !isAdmin) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only an administrator can change an agent’s home city.',
      );
    }
    if (current.version !== input.version) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'This profile changed since you loaded it. Reload and try again.',
      );
    }

    const write: AgentProfileWrite = {
      availability: input.availability ?? current.availability,
      capacityProperties:
        input.capacityProperties ?? current.capacityProperties,
      capacityTenants: input.capacityTenants ?? current.capacityTenants,
      homeCityId:
        input.homeCityId !== undefined ? input.homeCityId : current.homeCityId,
      specialties: input.specialties ?? current.specialties,
    };
    const updated = await this.profiles
      .updateProfile(agentUserId, write, input.version)
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
    if (!updated) {
      throw new AppError(
        409,
        'VERSION_CONFLICT',
        'This profile changed since you loaded it. Reload and try again.',
      );
    }
    return updated;
  }

  /** Administrator creates the agent profile for a user who already holds the AGENT role. */
  async provision(
    agentUserId: string,
    input: ProvisionAgentInput,
  ): Promise<AgentProfileView> {
    const hasRole = await this.profiles.userHasRole(agentUserId, 'AGENT');
    if (!hasRole) {
      throw new AppError(
        422,
        'AGENT_ROLE_REQUIRED',
        'Grant the AGENT role to this user before creating a profile.',
      );
    }
    const existing = await this.profiles.findProfile(agentUserId);
    if (existing) {
      throw new AppError(
        409,
        'ALREADY_EXISTS',
        'This agent already has a profile.',
      );
    }
    return this.profiles
      .insertProfile(agentUserId, input.organizationId, {
        availability: input.availability ?? 'AVAILABLE',
        capacityProperties: input.capacityProperties,
        capacityTenants: input.capacityTenants,
        homeCityId: input.homeCityId ?? null,
        specialties: input.specialties,
      })
      .catch((error: unknown) => {
        throw translateDatabaseError(error);
      });
  }

  async assignmentsFor(
    actor: Actor,
    agentUserId: string,
    status: 'ACTIVE' | 'ENDED' | 'ALL',
  ): Promise<AssignmentView[]> {
    const isAdmin = actor.roles.includes('ADMIN');
    if (!isAdmin && actor.userId !== agentUserId) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'You can only view your own assignments.',
      );
    }
    await this.requireProfile(agentUserId);
    return this.assignments.listAgentAssignments(agentUserId, status);
  }

  private async requireProfile(agentUserId: string): Promise<AgentProfileView> {
    const profile = await this.profiles.findProfile(agentUserId);
    if (!profile)
      throw new AppError(404, 'AGENT_NOT_FOUND', 'The agent does not exist.');
    return profile;
  }
}
