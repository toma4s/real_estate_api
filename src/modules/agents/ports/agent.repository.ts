import type { PropertyType } from '../../properties/domain/property.model.js';
import type { AgentCandidate } from '../domain/assignment-ranking.js';
import type { RankingWeights } from '../domain/assignment-ranking.js';

export const AGENT_AVAILABILITY = [
  'AVAILABLE',
  'ON_LEAVE',
  'INACTIVE',
] as const;
export type AgentAvailability = (typeof AGENT_AVAILABILITY)[number];

export interface AgentProfileView {
  userId: string;
  fullName: string;
  organizationId: string;
  availability: AgentAvailability;
  capacityProperties: number;
  capacityTenants: number;
  homeCityId: string | null;
  homeCityName: string | null;
  specialties: PropertyType[];
  isSupervisor: boolean;
  activePropertyLoad: number;
  lastAssignedAt: string | null;
  version: number;
}

/** Writable profile fields. Replaces the stored values as a whole, under a version check. */
export interface AgentProfileWrite {
  availability: AgentAvailability;
  capacityProperties: number;
  capacityTenants: number;
  homeCityId: string | null;
  specialties: PropertyType[];
}

export interface ActiveRule {
  id: string;
  version: number;
  weights: RankingWeights;
}

export interface AgentProfileRepository {
  listProfiles(filter: {
    availability?: AgentAvailability;
  }): Promise<AgentProfileView[]>;
  findProfile(userId: string): Promise<AgentProfileView | null>;
  /** True when the user holds the AGENT role. Profiles are only created for agents. */
  userHasRole(userId: string, role: 'AGENT'): Promise<boolean>;
  insertProfile(
    userId: string,
    organizationId: string,
    write: AgentProfileWrite,
  ): Promise<AgentProfileView>;
  updateProfile(
    userId: string,
    write: AgentProfileWrite,
    expectedVersion: number,
  ): Promise<AgentProfileView | null>;
  findActiveRule(): Promise<ActiveRule | null>;
  listCandidates(): Promise<AgentCandidate[]>;
}

export type CommitResult =
  | { status: 'ASSIGNED'; assignmentId: string; decisionId: string }
  | { status: 'RETRY' };

export interface CommitAssignmentInput {
  propertyId: string;
  agentUserId: string;
  mode: 'AUTO' | 'MANUAL';
  trigger: 'PROPERTY_CREATED' | 'MANUAL';
  ruleId: string | null;
  candidates: unknown;
  reason: string | null;
  decidedByUserId: string | null;
  idempotencyKey: string;
  /** Automatic decisions respect capacity. Manual overrides may exceed it. */
  enforceCapacity: boolean;
}

export interface UnassignedDecisionInput {
  propertyId: string;
  trigger: 'PROPERTY_CREATED' | 'MANUAL';
  ruleId: string | null;
  mode: 'AUTO' | 'MANUAL';
  candidates: unknown;
  reason: string;
  decidedByUserId: string | null;
  idempotencyKey: string;
}

export interface AssignmentView {
  id: string;
  propertyId: string;
  propertyName: string;
  agentUserId: string;
  agentName: string;
  status: 'ACTIVE' | 'ENDED';
  mode: 'AUTO' | 'MANUAL';
  decisionId: string | null;
  reason: string | null;
  startedAt: string;
  endedAt: string | null;
  endedReason: string | null;
}

export interface DecisionView {
  id: string;
  propertyId: string;
  trigger: string;
  mode: 'AUTO' | 'MANUAL';
  outcome: 'ASSIGNED' | 'UNASSIGNED';
  chosenAgentUserId: string | null;
  reason: string | null;
  candidates: unknown;
  decidedByUserId: string | null;
  decidedAt: string;
}

export interface UnassignedItem {
  propertyId: string;
  propertyCode: string;
  propertyName: string;
  city: string;
  propertyType: PropertyType;
  status: string;
  lastReason: string | null;
  lastDecisionId: string | null;
  lastDecidedAt: string | null;
}

export interface PropertySubjectRecord {
  propertyId: string;
  cityId: string | null;
  regionId: string | null;
  propertyType: PropertyType;
  deleted: boolean;
}

export interface AssignmentRepository {
  findPropertySubject(
    propertyId: string,
  ): Promise<PropertySubjectRecord | null>;
  /** Locks the agent, rechecks eligibility and capacity, and writes the decision and assignment atomically. */
  commitAssignment(input: CommitAssignmentInput): Promise<CommitResult>;
  recordUnassigned(input: UnassignedDecisionInput): Promise<string>;
  findDecision(decisionId: string): Promise<DecisionView | null>;
  findActiveAssignment(propertyId: string): Promise<AssignmentView | null>;
  findAssignment(assignmentId: string): Promise<AssignmentView | null>;
  endAssignment(
    assignmentId: string,
    decidedByUserId: string,
    reason: string,
  ): Promise<AssignmentView | null>;
  listAgentAssignments(
    agentUserId: string,
    status: 'ACTIVE' | 'ENDED' | 'ALL',
  ): Promise<AssignmentView[]>;
  listUnassigned(): Promise<UnassignedItem[]>;
}

export const AGENT_PROFILE_REPOSITORY = Symbol('AGENT_PROFILE_REPOSITORY');
export const ASSIGNMENT_REPOSITORY = Symbol('ASSIGNMENT_REPOSITORY');
