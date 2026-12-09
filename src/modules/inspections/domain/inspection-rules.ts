/** The eight fixed condition areas (PRD Module 4, US-032). Codes match operations.inspection_items. */
export const INSPECTION_AREAS = [
  'WALLS',
  'FLOORING',
  'DOORS',
  'WINDOWS',
  'ELECTRICAL',
  'PLUMBING',
  'APPLIANCES',
  'FURNITURE',
] as const;
export type InspectionArea = (typeof INSPECTION_AREAS)[number];

export const CONDITIONS = ['GOOD', 'FAIR', 'POOR', 'DAMAGED'] as const;
export type Condition = (typeof CONDITIONS)[number];

/**
 * Types this release schedules. MOVE_IN and MOVE_OUT need a lease, which the lease module
 * (Sprint 6) provides, so they are not offered yet.
 */
export const SCHEDULABLE_TYPES = ['INITIAL', 'ROUTINE', 'MAINTENANCE'] as const;
export type SchedulableType = (typeof SCHEDULABLE_TYPES)[number];

export type InspectionStatus =
  'SCHEDULED' | 'IN_PROGRESS' | 'SUBMITTED' | 'COMPLETED' | 'CANCELLED';

/**
 * Score formula version 1. The product has not yet defined the formula (OD-16). Each
 * condition maps to a fixed score and the overall score is the plain mean of the eight areas.
 * Changing the mapping means a new version, so old reports keep the score they were given.
 */
export const SCORE_FORMULA_VERSION = 1;
const CONDITION_SCORES: Record<Condition, number> = {
  GOOD: 100,
  FAIR: 70,
  POOR: 40,
  DAMAGED: 0,
};

export function scoreFor(condition: Condition): number {
  return CONDITION_SCORES[condition];
}

/** Mean of the item scores, rounded to two places. Null while any area is still unrated. */
export function overallScore(
  scores: readonly (number | null)[],
): number | null {
  if (scores.length === 0 || scores.some((score) => score === null))
    return null;
  const total = scores.reduce<number>(
    (sum, score) => sum + (score as number),
    0,
  );
  return Math.round((total / scores.length) * 100) / 100;
}

/** Reminders go out 24 hours before the inspection (US-031). If that moment has passed, remind now. */
export function reminderDueAt(scheduledFor: Date, now: Date): Date {
  const twentyFourHoursBefore = new Date(
    scheduledFor.getTime() - 24 * 60 * 60 * 1000,
  );
  return twentyFourHoursBefore > now ? twentyFourHoursBefore : now;
}

export function isOpen(status: InspectionStatus): boolean {
  return status === 'SCHEDULED' || status === 'IN_PROGRESS';
}
