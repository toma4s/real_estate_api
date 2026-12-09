import type { PropertyStatus } from '../domain/property-status.js';
import type { CoreFields, PropertyView } from '../domain/property.model.js';

export type PropertyScope =
  | { kind: 'ALL' }
  | { kind: 'OWNER'; ownerUserId: string }
  | { kind: 'AGENT'; agentUserId: string };

/** Everything that can change on a property. Written as a whole, under a version check. */
export interface PropertyWrite extends CoreFields {
  description: string | null;
}

export interface NewProperty extends PropertyWrite {
  id: string;
  propertyCode: string;
  ownerUserId: string;
}

export interface StatusChange {
  propertyId: string;
  expectedVersion: number;
  from: PropertyStatus;
  to: PropertyStatus;
  previousStatus: PropertyStatus | null;
  reason: string | null;
  actorUserId: string;
  publishedAt: Date | null;
}

export interface StatusHistoryEntry {
  fromStatus: PropertyStatus | null;
  toStatus: PropertyStatus;
  changedByUserId: string | null;
  changedAt: string;
  reason: string | null;
}

/** A city a property can be listed in. Reference data, read-only in the API. */
export interface CityOption {
  id: string;
  name: string;
  state: string;
  countryCode: string;
}

export interface CityRef {
  id: string;
  name: string;
  state: string;
  countryCode: string;
  regionId: string;
}

export interface PropertyRepository {
  findCity(cityId: string): Promise<CityRef | null>;
  insertProperty(
    input: NewProperty,
    actorUserId: string,
  ): Promise<PropertyView>;
  findProperty(propertyId: string): Promise<PropertyView | null>;
  listProperties(
    scope: PropertyScope,
    filter: { status?: PropertyStatus; limit: number; offset: number },
  ): Promise<PropertyView[]>;
  updateProperty(
    propertyId: string,
    write: PropertyWrite,
    expectedVersion: number,
  ): Promise<PropertyView | null>;
  changeStatus(change: StatusChange): Promise<PropertyView | null>;
  softDeleteDraft(
    propertyId: string,
    expectedVersion: number,
  ): Promise<boolean>;
  listStatusHistory(propertyId: string): Promise<StatusHistoryEntry[]>;
  hasAvailableCover(propertyId: string): Promise<boolean>;
  listCities(): Promise<CityOption[]>;
}

export const PROPERTY_REPOSITORY = Symbol('PROPERTY_REPOSITORY');
