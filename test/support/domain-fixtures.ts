import type { Actor } from '../../src/common/auth/actor.js';
import type { Role } from '../../src/common/auth/roles.js';
import type { PropertyView } from '../../src/modules/properties/domain/property.model.js';
import { InMemoryStore } from './in-memory-store.js';

/** City and region IDs from the seed data in database/schema.sql (Kochi and Thiruvananthapuram). */
export const KOCHI_ID = '00000000-0000-0000-0000-000000000201';
export const THIRUVANANTHAPURAM_ID = '00000000-0000-0000-0000-000000000202';
export const ERNAKULAM_REGION_ID = '00000000-0000-0000-0000-000000000103';
export const TVM_REGION_ID = '00000000-0000-0000-0000-000000000104';
export const ASSIGNMENT_RULE_ID = '00000000-0000-0000-0000-000000000501';

/** A store seeded with the two cities and the active assignment rule from the schema. */
export function seededStore(): InMemoryStore {
  const store = new InMemoryStore();
  store.cities.set(KOCHI_ID, {
    id: KOCHI_ID,
    name: 'Kochi',
    state: 'Kerala',
    countryCode: 'IN',
    regionId: ERNAKULAM_REGION_ID,
  });
  store.cities.set(THIRUVANANTHAPURAM_ID, {
    id: THIRUVANANTHAPURAM_ID,
    name: 'Thiruvananthapuram',
    state: 'Kerala',
    countryCode: 'IN',
    regionId: TVM_REGION_ID,
  });
  store.rule = {
    id: ASSIGNMENT_RULE_ID,
    version: 1,
    weights: { coverage: 0.35, workload: 0.35, type_fit: 0.15, fairness: 0.15 },
  };
  return store;
}

export function addUser(
  store: InMemoryStore,
  userId: string,
  fullName: string,
  roles: Role[],
): void {
  store.users.set(userId, { fullName, roles: new Set(roles) });
}

/** Adds an agent profile. Coverage is the city given; specialties empty means generalist. */
export function addAgent(
  store: InMemoryStore,
  userId: string,
  options: {
    cityId?: string | null;
    capacity?: number;
    availability?: 'AVAILABLE' | 'ON_LEAVE' | 'INACTIVE';
  } = {},
): void {
  addUser(store, userId, `Agent ${userId.slice(0, 4)}`, ['AGENT']);
  store.profiles.set(userId, {
    userId,
    organizationId: '00000000-0000-0000-0000-0000000000aa',
    availability: options.availability ?? 'AVAILABLE',
    capacityProperties: options.capacity ?? 10,
    capacityTenants: 10,
    homeCityId: options.cityId === undefined ? KOCHI_ID : options.cityId,
    isSupervisor: false,
    lastAssignedAt: null,
    version: 1,
    specialties: [],
  });
}

export function actorFor(userId: string, roles: Role[]): Actor {
  return {
    userId,
    roles,
    tokenVersion: 1,
    sessionId: `session-${userId.slice(0, 8)}`,
  };
}

export function validPropertyInput(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Sea View Apartment',
    propertyType: 'APARTMENT' as const,
    description: 'Two bedroom apartment with a balcony facing the backwaters.',
    addressLine1: '12 Marine Drive',
    addressLine2: null,
    locality: 'Marine Drive',
    cityId: KOCHI_ID,
    postalCode: '682011',
    latitude: 9.9816,
    longitude: 76.2999,
    bedrooms: 2,
    bathrooms: 2,
    areaValue: '1100.00',
    areaUnit: 'SQFT' as const,
    furnishedStatus: 'SEMI_FURNISHED' as const,
    rentAmount: '28000.00',
    securityDeposit: '56000.00',
    currency: 'INR',
    availableFrom: '2027-01-01',
    inspectionIntervalMonths: 6,
    ...overrides,
  };
}

/** Sets a property's status directly, for tests that need a state the API reaches only through other modules. */
export function forceStatus(
  store: InMemoryStore,
  propertyId: string,
  status: PropertyView['status'],
): void {
  const stored = store.properties.get(propertyId);
  if (!stored) throw new Error(`No property ${propertyId}`);
  stored.view = { ...stored.view, status, version: stored.view.version + 1 };
}
