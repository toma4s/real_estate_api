import type { FieldProblem } from '../../../common/errors/app-error.js';

/**
 * Tenant applications (PRD Module 7, Sprint 5). A tenant fills in the details and references,
 * submits, the property's agent reviews, and the owner approves or rejects. Lease generation
 * starts from an approved application and is built in Sprint 6.
 */
export const APPLICATION_STATUSES = [
  'DRAFT',
  'SUBMITTED',
  'UNDER_REVIEW',
  'APPROVED',
  'REJECTED',
] as const;
export type ApplicationStatus = (typeof APPLICATION_STATUSES)[number];

export const EMPLOYMENT_TYPES = [
  'EMPLOYED',
  'SELF_EMPLOYED',
  'STUDENT',
  'RETIRED',
  'OTHER',
] as const;
export type EmploymentType = (typeof EMPLOYMENT_TYPES)[number];

export const RECOMMENDATIONS = ['APPROVE', 'REJECT', 'NEEDS_INFO'] as const;
export type Recommendation = (typeof RECOMMENDATIONS)[number];

export const DECISIONS = ['APPROVE', 'REJECT'] as const;
export type Decision = (typeof DECISIONS)[number];

export const MAX_REFERENCES = 5;
export const MIN_REJECTION_REASON = 3;

/** The agent can review a submitted or under-review application. */
export const REVIEWABLE_FROM: readonly ApplicationStatus[] = [
  'SUBMITTED',
  'UNDER_REVIEW',
];
/** The owner decides only after the agent has reviewed. */
export const DECIDABLE_FROM: readonly ApplicationStatus[] = ['UNDER_REVIEW'];

/** Monthly income as a decimal string with at most two places, for example "45000.00". */
export const MONEY_PATTERN = /^\d{1,12}(\.\d{1,2})?$/;
export const CURRENCY_PATTERN = /^[A-Z]{3}$/;
export const PHONE_PATTERN = /^\+?[0-9 ()-]{5,20}$/;

export interface ApplicationDetails {
  desiredMoveIn: string | null;
  monthlyIncome: string | null;
  incomeCurrency: string | null;
  employmentType: EmploymentType | null;
  employerName: string | null;
}

export interface ReferenceInput {
  fullName: string;
  relationship: string;
  phone: string | null;
  email: string | null;
}

/** Who is asking, and whether they hold the administrator role. */
export interface Viewer {
  userId: string;
  admin: boolean;
}

/** The parts of an application that decide who may see it. */
export interface VisibilityFacts {
  status: ApplicationStatus;
  tenantUserId: string;
  agentUserId: string | null;
  ownerUserId: string;
}

/**
 * Who may see an application. Drafts belong to the tenant alone. After submission the property's
 * agent sees it, and the owner sees it once the agent has reviewed it. Administrators see every
 * application that has been submitted. The SQL list query uses the same rules.
 */
export function canSeeApplication(
  viewer: Viewer,
  app: VisibilityFacts,
): boolean {
  if (app.tenantUserId === viewer.userId) return true;
  if (app.status === 'DRAFT') return false;
  if (viewer.admin) return true;
  if (app.agentUserId === viewer.userId) return true;
  return (
    app.ownerUserId === viewer.userId &&
    (app.status === 'UNDER_REVIEW' ||
      app.status === 'APPROVED' ||
      app.status === 'REJECTED')
  );
}

/** Field problems in the tenant's details. Only the rules that can be checked without other data. */
export function detailProblems(
  details: ApplicationDetails,
  today: string,
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (details.monthlyIncome !== null) {
    if (!MONEY_PATTERN.test(details.monthlyIncome)) {
      problems.push({
        field: 'monthlyIncome',
        message: 'Enter the amount as a number, for example 45000 or 45000.50.',
      });
    }
    if (
      details.incomeCurrency === null ||
      !CURRENCY_PATTERN.test(details.incomeCurrency)
    ) {
      problems.push({
        field: 'incomeCurrency',
        message: 'Choose the currency of the income.',
      });
    }
  }
  if (details.desiredMoveIn !== null && details.desiredMoveIn < today) {
    problems.push({
      field: 'desiredMoveIn',
      message: 'The move-in date cannot be in the past.',
    });
  }
  return problems;
}

/** Everything a submission needs. Each missing item is returned as a field problem. */
export function submissionProblems(app: {
  details: ApplicationDetails;
  referenceCount: number;
}): FieldProblem[] {
  const problems: FieldProblem[] = [];
  const { details } = app;
  if (details.desiredMoveIn === null) {
    problems.push({
      field: 'desiredMoveIn',
      message: 'Choose when you want to move in.',
    });
  }
  if (details.monthlyIncome === null) {
    problems.push({
      field: 'monthlyIncome',
      message: 'Enter your monthly income.',
    });
  }
  if (details.employmentType === null) {
    problems.push({
      field: 'employmentType',
      message: 'Choose your employment type.',
    });
  }
  if (app.referenceCount === 0) {
    problems.push({
      field: 'references',
      message: 'Add at least one reference.',
    });
  }
  return problems;
}

/** Each reference needs a way to reach them: a phone number, an email address, or both. */
export function referenceProblems(items: ReferenceInput[]): FieldProblem[] {
  const problems: FieldProblem[] = [];
  items.forEach((item, index) => {
    if (item.phone === null && item.email === null) {
      problems.push({
        field: `references[${index}]`,
        message: 'Add a phone number or an email address for this reference.',
      });
    }
  });
  return problems;
}

export function isDraft(status: ApplicationStatus): boolean {
  return status === 'DRAFT';
}

export function decisionStatus(decision: Decision): ApplicationStatus {
  return decision === 'APPROVE' ? 'APPROVED' : 'REJECTED';
}
