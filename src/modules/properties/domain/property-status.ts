/**
 * Property lifecycle (architecture 4.7, PRD Module 2). Only the transitions listed here are
 * legal. Every other pair is refused with PROPERTY_INVALID_TRANSITION.
 */
export const PROPERTY_STATUSES = [
  'DRAFT',
  'INSPECTION_PENDING',
  'READY_FOR_REVIEW',
  'PUBLISHED',
  'OCCUPIED',
  'MAINTENANCE',
  'INACTIVE',
] as const;
export type PropertyStatus = (typeof PROPERTY_STATUSES)[number];

const TRANSITIONS: Readonly<Record<PropertyStatus, readonly PropertyStatus[]>> =
  {
    DRAFT: ['INSPECTION_PENDING', 'INACTIVE'],
    INSPECTION_PENDING: ['READY_FOR_REVIEW', 'INACTIVE'],
    READY_FOR_REVIEW: ['INSPECTION_PENDING', 'PUBLISHED', 'INACTIVE'],
    PUBLISHED: ['OCCUPIED', 'MAINTENANCE', 'INACTIVE'],
    OCCUPIED: ['MAINTENANCE'],
    // From MAINTENANCE the only exits are back to the status it was entered from, or INACTIVE.
    MAINTENANCE: ['INACTIVE'],
    INACTIVE: ['INSPECTION_PENDING'],
  };

/**
 * Checks one transition. `previous` is the status a property was in before MAINTENANCE or
 * INACTIVE, and it decides where MAINTENANCE may return to.
 */
export function canTransition(
  from: PropertyStatus,
  to: PropertyStatus,
  previous: PropertyStatus | null,
): boolean {
  if (from === 'MAINTENANCE' && previous !== null && to === previous) {
    return previous === 'PUBLISHED' || previous === 'OCCUPIED';
  }
  return TRANSITIONS[from].includes(to);
}

/**
 * previous_status as stored in property.properties. It records where the property came
 * from when it enters MAINTENANCE or INACTIVE. Leaving MAINTENANCE keeps the status it
 * came from, because the schema does not allow MAINTENANCE as a previous status.
 */
export function previousStatusFor(
  from: PropertyStatus,
  to: PropertyStatus,
  currentPrevious: PropertyStatus | null,
): PropertyStatus | null {
  if (to === 'MAINTENANCE' || to === 'INACTIVE') {
    return from === 'MAINTENANCE' ? currentPrevious : from;
  }
  return null;
}
