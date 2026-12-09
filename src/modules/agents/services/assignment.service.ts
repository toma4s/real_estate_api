import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AppError } from '../../../common/errors/app-error.js';
import {
  AssignmentSubject,
  rankCandidates,
} from '../domain/assignment-ranking.js';
import {
  AGENT_PROFILE_REPOSITORY,
  ASSIGNMENT_REPOSITORY,
} from '../ports/agent.repository.js';
import type {
  AgentProfileRepository,
  AssignmentRepository,
  AssignmentView,
  DecisionView,
  UnassignedItem,
} from '../ports/agent.repository.js';

/** Retries after a capacity race (architecture 7.6). */
const MAX_ATTEMPTS = 3;

export type AssignmentOutcome =
  | {
      status: 'ASSIGNED';
      agentUserId: string;
      assignmentId: string;
      decisionId: string;
    }
  | { status: 'UNASSIGNED'; reason: string; decisionId: string | null };

/**
 * The assignment engine for properties (architecture 7.3 to 7.5). Automatic decisions
 * rank the eligible agents and commit the winner under a row lock. Manual decisions skip
 * ranking but still write a decision with a mandatory reason.
 */
@Injectable()
export class AssignmentService {
  constructor(
    @Inject(AGENT_PROFILE_REPOSITORY)
    private readonly profiles: AgentProfileRepository,
    @Inject(ASSIGNMENT_REPOSITORY)
    private readonly assignments: AssignmentRepository,
  ) {}

  /** Assigns a newly created property. Idempotent per property: a repeated trigger hits the decision's unique key. */
  async assignNewProperty(propertyId: string): Promise<AssignmentOutcome> {
    const trigger = 'PROPERTY_CREATED' as const;
    const idempotencyKey = `assign:PROPERTY:${propertyId}:${trigger}`;

    const subject = await this.assignments.findPropertySubject(propertyId);
    if (!subject || subject.deleted) {
      throw new AppError(
        404,
        'PROPERTY_NOT_FOUND',
        'The property does not exist.',
      );
    }
    if (subject.cityId === null || subject.regionId === null) {
      return { status: 'UNASSIGNED', reason: 'NO_CITY', decisionId: null };
    }
    const assignmentSubject: AssignmentSubject = {
      cityId: subject.cityId,
      regionId: subject.regionId,
      propertyType: subject.propertyType,
    };

    let ruleId: string | null = null;
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt += 1) {
      const rule = await this.profiles.findActiveRule();
      if (!rule)
        return {
          status: 'UNASSIGNED',
          reason: 'NO_ACTIVE_RULE',
          decisionId: null,
        };
      ruleId = rule.id;

      const candidates = await this.profiles.listCandidates();
      const { ranked, rejected } = rankCandidates(
        candidates,
        assignmentSubject,
        rule.weights,
        new Date(),
      );
      const summary = { ranked, rejected };

      const best = ranked[0];
      if (!best) {
        const decisionId = await this.assignments.recordUnassigned({
          propertyId,
          trigger,
          ruleId: rule.id,
          mode: 'AUTO',
          candidates: summary,
          reason: 'NO_ELIGIBLE_AGENT',
          decidedByUserId: null,
          idempotencyKey,
        });
        return {
          status: 'UNASSIGNED',
          reason: 'NO_ELIGIBLE_AGENT',
          decisionId,
        };
      }

      const result = await this.commit({
        propertyId,
        agentUserId: best.userId,
        mode: 'AUTO',
        trigger,
        ruleId: rule.id,
        candidates: summary,
        reason: null,
        decidedByUserId: null,
        idempotencyKey,
        enforceCapacity: true,
      });
      if (result.status === 'ASSIGNED') {
        return {
          status: 'ASSIGNED',
          agentUserId: best.userId,
          assignmentId: result.assignmentId,
          decisionId: result.decisionId,
        };
      }
      // Capacity or availability changed after ranking. Rank again.
    }

    // The loop ran at least once, so ruleId is set.
    const decisionId = await this.assignments.recordUnassigned({
      propertyId,
      trigger,
      ruleId,
      mode: 'AUTO',
      candidates: { ranked: [], rejected: [] },
      reason: 'CAPACITY_RACE',
      decidedByUserId: null,
      idempotencyKey,
    });
    return { status: 'UNASSIGNED', reason: 'CAPACITY_RACE', decisionId };
  }

  /** Administrator override. The reason is mandatory and the decision is recorded with mode MANUAL. */
  async assignManually(input: {
    propertyId: string;
    agentUserId: string;
    reason: string;
    actorUserId: string;
  }): Promise<{ assignmentId: string; decisionId: string }> {
    const subject = await this.assignments.findPropertySubject(
      input.propertyId,
    );
    if (!subject || subject.deleted) {
      throw new AppError(
        404,
        'PROPERTY_NOT_FOUND',
        'The property does not exist.',
      );
    }
    const result = await this.commit({
      propertyId: input.propertyId,
      agentUserId: input.agentUserId,
      mode: 'MANUAL',
      trigger: 'MANUAL',
      ruleId: null,
      candidates: { ranked: [], rejected: [] },
      reason: input.reason,
      decidedByUserId: input.actorUserId,
      idempotencyKey: `assign:PROPERTY:${input.propertyId}:MANUAL:${randomUUID()}`,
      enforceCapacity: false,
    });
    if (result.status !== 'ASSIGNED') {
      throw new AppError(
        409,
        'ASSIGNMENT_CONFLICT',
        'The assignment changed while it was being saved. Try again.',
      );
    }
    return { assignmentId: result.assignmentId, decisionId: result.decisionId };
  }

  /** Ends an active assignment. The property then appears in the unassigned queue until someone assigns it. */
  async endAssignment(input: {
    assignmentId: string;
    reason: string;
    actorUserId: string;
  }): Promise<AssignmentView> {
    const current = await this.assignments.findAssignment(input.assignmentId);
    if (!current)
      throw new AppError(
        404,
        'ASSIGNMENT_NOT_FOUND',
        'The assignment does not exist.',
      );
    if (current.status !== 'ACTIVE') {
      throw new AppError(
        409,
        'ASSIGNMENT_NOT_ACTIVE',
        'This assignment has already ended.',
      );
    }
    const ended = await this.assignments.endAssignment(
      input.assignmentId,
      input.actorUserId,
      input.reason,
    );
    if (!ended) {
      throw new AppError(
        409,
        'ASSIGNMENT_NOT_ACTIVE',
        'This assignment has already ended.',
      );
    }
    return ended;
  }

  /** Properties with no active agent, each with the reason the engine could not place it (US-029). */
  listUnassigned(): Promise<UnassignedItem[]> {
    return this.assignments.listUnassigned();
  }

  async getDecision(decisionId: string): Promise<DecisionView> {
    const decision = await this.assignments.findDecision(decisionId);
    if (!decision)
      throw new AppError(
        404,
        'DECISION_NOT_FOUND',
        'The assignment decision does not exist.',
      );
    return decision;
  }

  private async commit(
    input: Parameters<AssignmentRepository['commitAssignment']>[0],
  ) {
    try {
      return await this.assignments.commitAssignment(input);
    } catch (error) {
      // 23505: the one-active-agent index or the decision idempotency key rejected a duplicate.
      if ((error as { code?: string }).code === '23505') {
        throw new AppError(
          409,
          'ASSIGNMENT_CONFLICT',
          'The property already has a pending assignment decision.',
        );
      }
      throw error;
    }
  }
}
