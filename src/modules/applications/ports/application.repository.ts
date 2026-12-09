import type {
  ApplicationDetails,
  ApplicationStatus,
  EmploymentType,
  Recommendation,
  ReferenceInput,
  Viewer,
} from '../domain/application-rules.js';

export interface ReferenceView {
  id: string;
  fullName: string;
  relationship: string;
  phone: string | null;
  email: string | null;
  sortOrder: number;
}

export interface HistoryView {
  fromStatus: ApplicationStatus | null;
  toStatus: ApplicationStatus;
  changedAt: string;
  changedByUserId: string | null;
  reason: string | null;
}

export interface ApplicationView {
  id: string;
  applicationCode: string;
  propertyId: string;
  propertyName: string;
  propertyCode: string;
  propertyStatus: string;
  ownerUserId: string;
  agentUserId: string | null;
  agentName: string | null;
  tenantUserId: string;
  tenantName: string;
  status: ApplicationStatus;
  desiredMoveIn: string | null;
  monthlyIncome: string | null;
  incomeCurrency: string | null;
  employmentType: EmploymentType | null;
  employerName: string | null;
  submittedAt: string | null;
  reviewerUserId: string | null;
  agentRecommendation: Recommendation | null;
  agentRecommendationNotes: string | null;
  reviewedAt: string | null;
  decidedByUserId: string | null;
  decisionRole: 'OWNER' | 'AGENT' | null;
  decidedAt: string | null;
  decisionReason: string | null;
  version: number;
  createdAt: string;
  updatedAt: string;
  references: ReferenceView[];
  statusHistory: HistoryView[];
}

export interface ApplicationSummary {
  id: string;
  applicationCode: string;
  propertyId: string;
  propertyName: string;
  propertyCode: string;
  tenantUserId: string;
  tenantName: string;
  status: ApplicationStatus;
  monthlyIncome: string | null;
  incomeCurrency: string | null;
  submittedAt: string | null;
  updatedAt: string;
  version: number;
}

export interface ApplicationFilter {
  status?: ApplicationStatus;
  propertyId?: string;
}

export interface ApplicationRepository {
  hasActiveApplication(
    propertyId: string,
    tenantUserId: string,
  ): Promise<boolean>;
  createApplication(input: {
    id: string;
    code: string;
    propertyId: string;
    tenantUserId: string;
  }): Promise<void>;
  findApplication(applicationId: string): Promise<ApplicationView | null>;
  /** Only the applications the viewer may see, newest activity first. */
  listVisible(
    viewer: Viewer,
    filter: ApplicationFilter,
  ): Promise<ApplicationSummary[]>;
  /** Replaces the details of a draft, if the version still matches. */
  updateDetails(input: {
    applicationId: string;
    expectedVersion: number;
    details: ApplicationDetails;
  }): Promise<boolean>;
  /** Replaces the references of a draft, if the version still matches. */
  replaceReferences(input: {
    applicationId: string;
    expectedVersion: number;
    items: ReferenceInput[];
  }): Promise<boolean>;
  /**
   * Moves the application if it is in one of `from` and the version matches. Writes a status
   * history row when the status changes, in the same transaction.
   */
  transition(input: {
    applicationId: string;
    expectedVersion: number;
    from: readonly ApplicationStatus[];
    to: ApplicationStatus;
    changedByUserId: string;
    reason: string | null;
    submittedAt?: Date;
    review?: {
      reviewerUserId: string;
      recommendation: Recommendation;
      notes: string | null;
      reviewedAt: Date;
    };
    decision?: {
      decidedByUserId: string;
      decidedAt: Date;
      decisionReason: string | null;
    };
  }): Promise<boolean>;
}

export const APPLICATION_REPOSITORY = Symbol('APPLICATION_REPOSITORY');
