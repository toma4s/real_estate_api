import { describe, expect, it } from 'vitest';
import { canTransition, previousStatusFor } from './property-status.js';

describe('property status machine', () => {
  it('allows the transitions the architecture defines', () => {
    expect(canTransition('DRAFT', 'INSPECTION_PENDING', null)).toBe(true);
    expect(canTransition('INSPECTION_PENDING', 'READY_FOR_REVIEW', null)).toBe(
      true,
    );
    expect(canTransition('READY_FOR_REVIEW', 'PUBLISHED', null)).toBe(true);
    expect(canTransition('PUBLISHED', 'OCCUPIED', null)).toBe(true);
    expect(canTransition('INACTIVE', 'INSPECTION_PENDING', null)).toBe(true);
  });

  it('allows any non-terminal state to move to INACTIVE', () => {
    for (const from of [
      'DRAFT',
      'INSPECTION_PENDING',
      'READY_FOR_REVIEW',
      'PUBLISHED',
      'MAINTENANCE',
    ] as const) {
      expect(canTransition(from, 'INACTIVE', null)).toBe(true);
    }
  });

  it('refuses transitions that skip steps', () => {
    expect(canTransition('DRAFT', 'PUBLISHED', null)).toBe(false);
    expect(canTransition('DRAFT', 'READY_FOR_REVIEW', null)).toBe(false);
    expect(canTransition('INSPECTION_PENDING', 'PUBLISHED', null)).toBe(false);
    expect(canTransition('INACTIVE', 'PUBLISHED', null)).toBe(false);
    expect(canTransition('OCCUPIED', 'INACTIVE', null)).toBe(false);
  });

  it('returns maintenance only to the status it was entered from', () => {
    expect(canTransition('MAINTENANCE', 'PUBLISHED', 'PUBLISHED')).toBe(true);
    expect(canTransition('MAINTENANCE', 'OCCUPIED', 'OCCUPIED')).toBe(true);
    expect(canTransition('MAINTENANCE', 'DRAFT', 'PUBLISHED')).toBe(false);
  });

  it('records the origin status for maintenance and inactive, and keeps it when leaving maintenance', () => {
    expect(previousStatusFor('PUBLISHED', 'MAINTENANCE', null)).toBe(
      'PUBLISHED',
    );
    expect(previousStatusFor('PUBLISHED', 'INACTIVE', null)).toBe('PUBLISHED');
    expect(previousStatusFor('MAINTENANCE', 'INACTIVE', 'OCCUPIED')).toBe(
      'OCCUPIED',
    );
    expect(previousStatusFor('DRAFT', 'INSPECTION_PENDING', null)).toBeNull();
  });
});
