import type {
  ApplicationStatus,
  Viewer,
} from '../../src/modules/applications/domain/application-rules.js';
import { canSeeApplication } from '../../src/modules/applications/domain/application-rules.js';
import type {
  ApplicationFilter,
  ApplicationRepository,
  ApplicationSummary,
  ApplicationView,
} from '../../src/modules/applications/ports/application.repository.js';
import type { InMemoryStore, StoredApplication } from './in-memory-store.js';

const ACTIVE: string[] = ['DRAFT', 'SUBMITTED', 'UNDER_REVIEW', 'APPROVED'];

/** In-memory ApplicationRepository over the shared store. Mirrors the SQL adapter's rules. */
export class InMemoryApplicationRepository implements ApplicationRepository {
  constructor(private readonly store: InMemoryStore) {}

  async hasActiveApplication(
    propertyId: string,
    tenantUserId: string,
  ): Promise<boolean> {
    return [...this.store.applications.values()].some(
      (app) =>
        app.propertyId === propertyId &&
        app.tenantUserId === tenantUserId &&
        ACTIVE.includes(app.status),
    );
  }

  async createApplication(input: {
    id: string;
    code: string;
    propertyId: string;
    tenantUserId: string;
  }): Promise<void> {
    const now = new Date();
    this.store.applications.set(input.id, {
      id: input.id,
      code: input.code,
      propertyId: input.propertyId,
      tenantUserId: input.tenantUserId,
      status: 'DRAFT',
      desiredMoveIn: null,
      monthlyIncome: null,
      incomeCurrency: null,
      employmentType: null,
      employerName: null,
      submittedAt: null,
      reviewerUserId: null,
      agentRecommendation: null,
      agentRecommendationNotes: null,
      reviewedAt: null,
      decidedByUserId: null,
      decidedAt: null,
      decisionReason: null,
      version: 1,
      createdAt: now,
      updatedAt: now,
      references: [],
      history: [],
    });
  }

  async findApplication(applicationId: string): Promise<ApplicationView | null> {
    const stored = this.store.applications.get(applicationId);
    return stored ? this.toView(stored) : null;
  }

  async listVisible(
    viewer: Viewer,
    filter: ApplicationFilter,
  ): Promise<ApplicationSummary[]> {
    return [...this.store.applications.values()]
      .filter((app) => (filter.status ? app.status === filter.status : true))
      .filter((app) =>
        filter.propertyId ? app.propertyId === filter.propertyId : true,
      )
      .filter((app) => canSeeApplication(viewer, this.facts(app)))
      .sort((a, b) => b.updatedAt.getTime() - a.updatedAt.getTime())
      .map((app) => {
        const tenant = this.store.users.get(app.tenantUserId);
        const property = this.store.properties.get(app.propertyId)?.view;
        return {
          id: app.id,
          applicationCode: app.code,
          propertyId: app.propertyId,
          propertyName: property?.name ?? '',
          propertyCode: property?.propertyCode ?? '',
          tenantUserId: app.tenantUserId,
          tenantName: tenant?.fullName ?? '',
          status: app.status as ApplicationStatus,
          monthlyIncome: app.monthlyIncome,
          incomeCurrency: app.incomeCurrency,
          submittedAt: app.submittedAt ? app.submittedAt.toISOString() : null,
          updatedAt: app.updatedAt.toISOString(),
          version: app.version,
        };
      });
  }

  async updateDetails(input: {
    applicationId: string;
    expectedVersion: number;
    details: {
      desiredMoveIn: string | null;
      monthlyIncome: string | null;
      incomeCurrency: string | null;
      employmentType: string | null;
      employerName: string | null;
    };
  }): Promise<boolean> {
    const stored = this.store.applications.get(input.applicationId);
    if (!stored || stored.version !== input.expectedVersion || stored.status !== 'DRAFT') {
      return false;
    }
    Object.assign(stored, input.details, {
      version: stored.version + 1,
      updatedAt: new Date(),
    });
    return true;
  }

  async replaceReferences(input: {
    applicationId: string;
    expectedVersion: number;
    items: {
      fullName: string;
      relationship: string;
      phone: string | null;
      email: string | null;
    }[];
  }): Promise<boolean> {
    const stored = this.store.applications.get(input.applicationId);
    if (!stored || stored.version !== input.expectedVersion || stored.status !== 'DRAFT') {
      return false;
    }
    stored.references = input.items.map((item) => ({ ...item }));
    stored.version += 1;
    stored.updatedAt = new Date();
    return true;
  }

  async transition(
    input: Parameters<ApplicationRepository['transition']>[0],
  ): Promise<boolean> {
    const stored = this.store.applications.get(input.applicationId);
    if (
      !stored ||
      stored.version !== input.expectedVersion ||
      !input.from.includes(stored.status as ApplicationStatus)
    ) {
      return false;
    }
    const from = stored.status;
    stored.status = input.to;
    stored.submittedAt = input.submittedAt ?? stored.submittedAt;
    if (input.review) {
      stored.reviewerUserId = input.review.reviewerUserId;
      stored.agentRecommendation = input.review.recommendation;
      stored.agentRecommendationNotes = input.review.notes;
      stored.reviewedAt = input.review.reviewedAt;
    }
    if (input.decision) {
      stored.decidedByUserId = input.decision.decidedByUserId;
      stored.decidedAt = input.decision.decidedAt;
      stored.decisionReason = input.decision.decisionReason;
    }
    stored.version += 1;
    stored.updatedAt = new Date();
    if (from !== input.to) {
      stored.history.push({
        fromStatus: from,
        toStatus: input.to,
        changedAt: new Date(),
        changedByUserId: input.changedByUserId,
        reason: input.reason,
      });
    }
    return true;
  }

  private facts(app: StoredApplication) {
    const property = this.store.properties.get(app.propertyId)?.view;
    return {
      status: app.status as ApplicationStatus,
      tenantUserId: app.tenantUserId,
      agentUserId: this.store.activeAgentFor(app.propertyId)?.userId ?? null,
      ownerUserId: property?.ownerUserId ?? '',
    };
  }

  private toView(app: StoredApplication): ApplicationView {
    const property = this.store.properties.get(app.propertyId)?.view;
    const agent = this.store.activeAgentFor(app.propertyId);
    const tenant = this.store.users.get(app.tenantUserId);
    return {
      id: app.id,
      applicationCode: app.code,
      propertyId: app.propertyId,
      propertyName: property?.name ?? '',
      propertyCode: property?.propertyCode ?? '',
      propertyStatus: property?.status ?? '',
      ownerUserId: property?.ownerUserId ?? '',
      agentUserId: agent?.userId ?? null,
      agentName: agent?.fullName ?? null,
      tenantUserId: app.tenantUserId,
      tenantName: tenant?.fullName ?? '',
      status: app.status as ApplicationStatus,
      desiredMoveIn: app.desiredMoveIn,
      monthlyIncome: app.monthlyIncome,
      incomeCurrency: app.incomeCurrency,
      employmentType: app.employmentType as ApplicationView['employmentType'],
      employerName: app.employerName,
      submittedAt: app.submittedAt ? app.submittedAt.toISOString() : null,
      reviewerUserId: app.reviewerUserId,
      agentRecommendation: app.agentRecommendation as ApplicationView['agentRecommendation'],
      agentRecommendationNotes: app.agentRecommendationNotes,
      reviewedAt: app.reviewedAt ? app.reviewedAt.toISOString() : null,
      decidedByUserId: app.decidedByUserId,
      decisionRole: app.decidedByUserId ? 'OWNER' : null,
      decidedAt: app.decidedAt ? app.decidedAt.toISOString() : null,
      decisionReason: app.decisionReason,
      version: app.version,
      createdAt: app.createdAt.toISOString(),
      updatedAt: app.updatedAt.toISOString(),
      references: app.references.map((ref, index) => ({
        id: `${app.id}-ref-${index}`,
        fullName: ref.fullName,
        relationship: ref.relationship,
        phone: ref.phone,
        email: ref.email,
        sortOrder: index,
      })),
      statusHistory: app.history.map((entry) => ({
        fromStatus: entry.fromStatus as ApplicationStatus | null,
        toStatus: entry.toStatus as ApplicationStatus,
        changedAt: entry.changedAt.toISOString(),
        changedByUserId: entry.changedByUserId,
        reason: entry.reason,
      })),
    };
  }
}
