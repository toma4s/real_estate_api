import { Inject, Injectable } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import type { Actor } from '../../../common/auth/actor.js';
import { AppError } from '../../../common/errors/app-error.js';
import { translateDatabaseError } from '../../../common/errors/database-errors.js';
import { PROPERTY_REPOSITORY } from '../../properties/ports/property.repository.js';
import type { PropertyRepository } from '../../properties/ports/property.repository.js';
import {
  canSeeApplication,
  DECIDABLE_FROM,
  decisionStatus,
  detailProblems,
  MAX_REFERENCES,
  MIN_REJECTION_REASON,
  referenceProblems,
  REVIEWABLE_FROM,
  submissionProblems,
} from '../domain/application-rules.js';
import type {
  ApplicationDetails,
  ApplicationStatus,
  Decision,
  Recommendation,
  ReferenceInput,
} from '../domain/application-rules.js';
import { APPLICATION_REPOSITORY } from '../ports/application.repository.js';
import type {
  ApplicationFilter,
  ApplicationRepository,
  ApplicationSummary,
  ApplicationView,
} from '../ports/application.repository.js';

/**
 * Tenant applications. Only the tenant edits a draft. Submitting routes the application to the
 * property's agent, who records a recommendation. The owner then approves or rejects it.
 */
@Injectable()
export class ApplicationsService {
  constructor(
    @Inject(APPLICATION_REPOSITORY) private readonly repo: ApplicationRepository,
    @Inject(PROPERTY_REPOSITORY)
    private readonly propertyRepo: PropertyRepository,
  ) {}

  // --- Creating and reading -----------------------------------------------

  async create(actor: Actor, propertyId: string): Promise<ApplicationView> {
    const property = await this.propertyRepo.findProperty(propertyId);
    if (!property) {
      throw new AppError(
        404,
        'PROPERTY_NOT_FOUND',
        'The property does not exist.',
      );
    }
    if (property.status !== 'PUBLISHED') {
      throw new AppError(
        409,
        'PROPERTY_NOT_ACCEPTING_APPLICATIONS',
        'This property is not accepting applications.',
      );
    }
    if (await this.repo.hasActiveApplication(propertyId, actor.userId)) {
      throw activeApplicationExists();
    }

    const id = randomUUID();
    await this.repo
      .createApplication({
        id,
        code: `APP-${randomBytes(5).toString('hex').toUpperCase()}`,
        propertyId,
        tenantUserId: actor.userId,
      })
      .catch((error: unknown) => {
        // The unique index catches two requests that race past the check above.
        if (isUniqueViolation(error)) throw activeApplicationExists();
        throw translateDatabaseError(error);
      });
    return this.requireVisible(actor, id);
  }

  async list(
    actor: Actor,
    filter: ApplicationFilter,
  ): Promise<ApplicationSummary[]> {
    return this.repo.listVisible(
      { userId: actor.userId, admin: actor.roles.includes('ADMIN') },
      filter,
    );
  }

  async get(actor: Actor, applicationId: string): Promise<ApplicationView> {
    return this.requireVisible(actor, applicationId);
  }

  // --- The tenant's draft ----------------------------------------------------

  async updateDetails(
    actor: Actor,
    applicationId: string,
    input: { version: number; details: ApplicationDetails },
  ): Promise<ApplicationView> {
    const app = await this.requireDraftOfTenant(actor, applicationId);
    requireVersion(app, input.version);
    const problems = detailProblems(input.details, todayIso());
    if (problems.length > 0) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Check the details you entered.',
        problems,
      );
    }
    const saved = await this.repo.updateDetails({
      applicationId,
      expectedVersion: input.version,
      details: input.details,
    });
    if (!saved) throw versionConflict();
    return this.requireVisible(actor, applicationId);
  }

  async replaceReferences(
    actor: Actor,
    applicationId: string,
    input: { version: number; items: ReferenceInput[] },
  ): Promise<ApplicationView> {
    const app = await this.requireDraftOfTenant(actor, applicationId);
    requireVersion(app, input.version);
    if (input.items.length < 1 || input.items.length > MAX_REFERENCES) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        `Add between 1 and ${MAX_REFERENCES} references.`,
        [{ field: 'references', message: `Add between 1 and ${MAX_REFERENCES} references.` }],
      );
    }
    const problems = referenceProblems(input.items);
    if (problems.length > 0) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Each reference needs a way to reach them.',
        problems,
      );
    }
    const saved = await this.repo.replaceReferences({
      applicationId,
      expectedVersion: input.version,
      items: input.items,
    });
    if (!saved) throw versionConflict();
    return this.requireVisible(actor, applicationId);
  }

  /** Submission needs every required item. The property must still be open and have an agent. */
  async submit(
    actor: Actor,
    applicationId: string,
    version: number,
  ): Promise<ApplicationView> {
    const app = await this.requireDraftOfTenant(actor, applicationId);
    requireVersion(app, version);

    const problems = submissionProblems({
      details: detailsOf(app),
      referenceCount: app.references.length,
    });
    if (problems.length > 0) {
      throw new AppError(
        422,
        'APPLICATION_INCOMPLETE',
        'Complete the application before you submit it.',
        problems,
      );
    }
    if (app.propertyStatus !== 'PUBLISHED') {
      throw new AppError(
        409,
        'PROPERTY_NOT_ACCEPTING_APPLICATIONS',
        'This property is no longer accepting applications.',
      );
    }
    if (app.agentUserId === null) {
      throw new AppError(
        409,
        'PROPERTY_NOT_ASSIGNED',
        'This property has no agent to review applications yet.',
      );
    }

    const moved = await this.repo.transition({
      applicationId,
      expectedVersion: version,
      from: ['DRAFT'],
      to: 'SUBMITTED',
      changedByUserId: actor.userId,
      reason: 'Submitted by the tenant',
      submittedAt: new Date(),
    });
    if (!moved) throw versionConflict();
    return this.requireVisible(actor, applicationId);
  }

  // --- Agent review and owner decision ----------------------------------------

  /** Only the property's agent may review. Reviewing moves the application to under review. */
  async review(
    actor: Actor,
    applicationId: string,
    input: { version: number; recommendation: Recommendation; notes: string | null },
  ): Promise<ApplicationView> {
    const app = await this.requireVisible(actor, applicationId);
    if (app.agentUserId !== actor.userId) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the agent assigned to this property can review the application.',
      );
    }
    if (!(REVIEWABLE_FROM as readonly string[]).includes(app.status)) {
      throw invalidState(app.status, 'be reviewed');
    }
    requireVersion(app, input.version);

    const moved = await this.repo.transition({
      applicationId,
      expectedVersion: input.version,
      from: REVIEWABLE_FROM,
      to: 'UNDER_REVIEW',
      changedByUserId: actor.userId,
      reason: 'Agent review recorded',
      review: {
        reviewerUserId: actor.userId,
        recommendation: input.recommendation,
        notes: input.notes,
        reviewedAt: new Date(),
      },
    });
    if (!moved) throw versionConflict();
    return this.requireVisible(actor, applicationId);
  }

  /**
   * Only the property's owner may decide, and only after review. Approval is the point where
   * lease generation can start (Sprint 6). A rejection needs a reason the tenant can read.
   */
  async decide(
    actor: Actor,
    applicationId: string,
    input: { version: number; decision: Decision; reason: string | null },
  ): Promise<ApplicationView> {
    const app = await this.requireVisible(actor, applicationId);
    if (app.ownerUserId !== actor.userId) {
      throw new AppError(
        403,
        'ROLE_NOT_ALLOWED',
        'Only the owner of this property can decide the application.',
      );
    }
    if (!(DECIDABLE_FROM as readonly string[]).includes(app.status)) {
      throw invalidState(app.status, 'be decided');
    }
    requireVersion(app, input.version);

    const reason = input.reason?.trim() || null;
    if (input.decision === 'REJECT' && (reason === null || reason.length < MIN_REJECTION_REASON)) {
      throw new AppError(
        400,
        'VALIDATION_FAILED',
        'Give a reason for rejecting the application.',
        [{ field: 'reason', message: `The reason needs at least ${MIN_REJECTION_REASON} characters.` }],
      );
    }

    const moved = await this.repo.transition({
      applicationId,
      expectedVersion: input.version,
      from: DECIDABLE_FROM,
      to: decisionStatus(input.decision),
      changedByUserId: actor.userId,
      reason,
      decision: {
        decidedByUserId: actor.userId,
        decidedAt: new Date(),
        decisionReason: reason,
      },
    });
    if (!moved) throw versionConflict();
    return this.requireVisible(actor, applicationId);
  }

  // --- Internals ------------------------------------------------------------------

  private async requireVisible(
    actor: Actor,
    applicationId: string,
  ): Promise<ApplicationView> {
    const app = await this.repo.findApplication(applicationId);
    if (!app || !canSeeApplication(viewerOf(actor), app)) {
      throw new AppError(
        404,
        'APPLICATION_NOT_FOUND',
        'The application does not exist.',
      );
    }
    return app;
  }

  /** Drafts are visible only to their tenant, so anyone else gets not-found. */
  private async requireDraftOfTenant(
    actor: Actor,
    applicationId: string,
  ): Promise<ApplicationView> {
    const app = await this.requireVisible(actor, applicationId);
    if (app.tenantUserId !== actor.userId) {
      throw new AppError(
        404,
        'APPLICATION_NOT_FOUND',
        'The application does not exist.',
      );
    }
    if (app.status !== 'DRAFT') {
      throw invalidState(app.status, 'be changed');
    }
    return app;
  }
}

function viewerOf(actor: Actor) {
  return { userId: actor.userId, admin: actor.roles.includes('ADMIN') };
}

function detailsOf(app: ApplicationView): ApplicationDetails {
  return {
    desiredMoveIn: app.desiredMoveIn,
    monthlyIncome: app.monthlyIncome,
    incomeCurrency: app.incomeCurrency,
    employmentType: app.employmentType,
    employerName: app.employerName,
  };
}

function requireVersion(app: ApplicationView, version: number): void {
  if (app.version !== version) throw versionConflict();
}

function versionConflict(): AppError {
  return new AppError(
    409,
    'VERSION_CONFLICT',
    'This application changed since you loaded it. Reload and try again.',
  );
}

function activeApplicationExists(): AppError {
  return new AppError(
    409,
    'APPLICATION_ACTIVE',
    'You already have an active application for this property.',
  );
}

function invalidState(status: ApplicationStatus, action: string): AppError {
  return new AppError(
    409,
    'INVALID_APPLICATION_STATE',
    `An application in ${status.toLowerCase().replace(/_/g, ' ')} status cannot ${action}.`,
  );
}

function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string }).code === '23505';
}

function todayIso(): string {
  return new Date().toISOString().slice(0, 10);
}
