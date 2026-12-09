import type { FieldProblem } from '../../../common/errors/app-error.js';
import type { PropertyStatus } from './property-status.js';
import type { PropertyView } from './property.model.js';

export const DESCRIPTION_MIN_LENGTH = 20;

/**
 * Core fields may change only while the property is a draft or inactive (US-020). Once an
 * inspection has started, the owner may change the description only.
 */
export function coreFieldsLocked(status: PropertyStatus): boolean {
  return status !== 'DRAFT' && status !== 'INACTIVE';
}

/** Problems that stop a draft from being submitted for inspection. Empty when it is ready. */
export function submitProblems(property: PropertyView): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (
    !property.description ||
    property.description.trim().length < DESCRIPTION_MIN_LENGTH
  ) {
    problems.push({
      field: 'description',
      message: `Describe the property in at least ${DESCRIPTION_MIN_LENGTH} characters before submitting.`,
    });
  }
  if (property.latitude === null || property.longitude === null) {
    problems.push({
      field: 'latitude',
      message:
        'Add the property location (latitude and longitude) before submitting.',
    });
  }
  return problems;
}

/** Problems that stop a property from being published (US-040, architecture 4.7). */
export function publishProblems(
  property: PropertyView,
  hasAvailableCover: boolean,
): FieldProblem[] {
  const problems: FieldProblem[] = [];
  if (property.latitude === null || property.longitude === null) {
    problems.push({
      field: 'latitude',
      message: 'The property needs a location to be published.',
    });
  }
  if (!hasAvailableCover) {
    problems.push({
      field: 'media',
      message:
        'Choose a cover image that has finished scanning before publishing.',
    });
  }
  return problems;
}
