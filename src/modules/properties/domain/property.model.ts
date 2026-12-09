import type { PropertyStatus } from './property-status.js';

export const PROPERTY_TYPES = [
  'APARTMENT',
  'VILLA',
  'HOUSE',
  'STUDIO',
  'COMMERCIAL',
  'OFFICE',
  'WAREHOUSE',
] as const;
export type PropertyType = (typeof PROPERTY_TYPES)[number];

export const FURNISHED_STATUSES = [
  'FURNISHED',
  'SEMI_FURNISHED',
  'UNFURNISHED',
] as const;
export type FurnishedStatus = (typeof FURNISHED_STATUSES)[number];

export const AREA_UNITS = ['SQFT', 'SQM'] as const;
export type AreaUnit = (typeof AREA_UNITS)[number];

/** Fields that define the property for inspection and listing. Locked once inspection starts. */
export interface CoreFields {
  name: string;
  propertyType: PropertyType;
  addressLine1: string;
  addressLine2: string | null;
  locality: string | null;
  cityId: string;
  city: string;
  state: string;
  countryCode: string;
  postalCode: string;
  latitude: number | null;
  longitude: number | null;
  bedrooms: number;
  bathrooms: number;
  areaValue: string;
  areaUnit: AreaUnit;
  furnishedStatus: FurnishedStatus;
  rentAmount: string;
  securityDeposit: string;
  currency: string;
  availableFrom: string;
  inspectionIntervalMonths: number | null;
}

/** A property as the API presents it. Money is a decimal string so no precision is lost. */
export interface PropertyView extends CoreFields {
  id: string;
  propertyCode: string;
  ownerUserId: string;
  description: string | null;
  status: PropertyStatus;
  previousStatus: PropertyStatus | null;
  statusChangedAt: string;
  publishedAt: string | null;
  version: number;
  activeAgent: { userId: string; fullName: string } | null;
  createdAt: string;
  updatedAt: string;
}

/** Keys the owner may change in every status, when the property allows edits at all. */
export const CORE_FIELD_KEYS = [
  'name',
  'propertyType',
  'addressLine1',
  'addressLine2',
  'locality',
  'cityId',
  'postalCode',
  'latitude',
  'longitude',
  'bedrooms',
  'bathrooms',
  'areaValue',
  'areaUnit',
  'furnishedStatus',
  'rentAmount',
  'securityDeposit',
  'currency',
  'availableFrom',
  'inspectionIntervalMonths',
] as const satisfies readonly (keyof CoreFields)[];
export type CoreFieldKey = (typeof CORE_FIELD_KEYS)[number];
