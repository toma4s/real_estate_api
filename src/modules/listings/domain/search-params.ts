import {
  FURNISHED_STATUSES,
  PROPERTY_TYPES,
} from '../../properties/domain/property.model.js';
import type {
  FurnishedStatus,
  PropertyType,
} from '../../properties/domain/property.model.js';

/** Radius options offered in the search (US-049). */
export const RADIUS_OPTIONS_KM = [1, 2, 5, 10] as const;
export const SORT_OPTIONS = [
  'newest',
  'rent_asc',
  'rent_desc',
  'distance',
] as const;
export type SortOption = (typeof SORT_OPTIONS)[number];

export interface SearchFilters {
  q: string | null;
  cityId: string | null;
  propertyType: PropertyType | null;
  furnished: FurnishedStatus | null;
  minRent: string | null;
  maxRent: string | null;
  minBedrooms: number | null;
  minBathrooms: number | null;
  availableBy: string | null;
  /** Landmark coordinates. Required together with radiusKm. */
  latitude: number | null;
  longitude: number | null;
  radiusKm: (typeof RADIUS_OPTIONS_KM)[number] | null;
  sort: SortOption;
  limit: number;
  offset: number;
}

export interface RawSearchQuery {
  q?: string;
  cityId?: string;
  propertyType?: string;
  furnished?: string;
  minRent?: string;
  maxRent?: string;
  minBedrooms?: string;
  minBathrooms?: string;
  availableBy?: string;
  latitude?: string;
  longitude?: string;
  radiusKm?: string;
  sort?: string;
  limit?: string;
  offset?: string;
}

export class SearchValidationError extends Error {
  constructor(
    readonly field: string,
    message: string,
  ) {
    super(message);
  }
}

const MONEY = /^\d{1,12}(\.\d{1,2})?$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Turns raw query-string values into validated filters. Missing or empty values mean "no filter". */
export function parseSearch(raw: RawSearchQuery): SearchFilters {
  const text = (value: string | undefined) =>
    value === undefined || value.trim() === '' ? null : value.trim();
  const integer = (
    field: string,
    value: string | undefined,
    min: number,
    max: number,
  ): number | null => {
    const v = text(value);
    if (v === null) return null;
    if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) {
      throw new SearchValidationError(
        field,
        `${field} must be a whole number from ${min} to ${max}.`,
      );
    }
    return Number(v);
  };
  const decimal = (
    field: string,
    value: string | undefined,
    min: number,
    max: number,
  ): number | null => {
    const v = text(value);
    if (v === null) return null;
    const n = Number(v);
    if (!Number.isFinite(n) || n < min || n > max)
      throw new SearchValidationError(
        field,
        `${field} must be between ${min} and ${max}.`,
      );
    return n;
  };
  const money = (field: string, value: string | undefined): string | null => {
    const v = text(value);
    if (v === null) return null;
    if (!MONEY.test(v))
      throw new SearchValidationError(
        field,
        `${field} must be an amount such as 20000 or 20000.50.`,
      );
    return v;
  };

  const propertyType = text(raw.propertyType);
  if (
    propertyType !== null &&
    !(PROPERTY_TYPES as readonly string[]).includes(propertyType)
  ) {
    throw new SearchValidationError(
      'propertyType',
      'Choose a known property type.',
    );
  }
  const furnished = text(raw.furnished);
  if (
    furnished !== null &&
    !(FURNISHED_STATUSES as readonly string[]).includes(furnished)
  ) {
    throw new SearchValidationError(
      'furnished',
      'Choose a known furnished status.',
    );
  }
  const cityId = text(raw.cityId);
  if (cityId !== null && !UUID.test(cityId))
    throw new SearchValidationError('cityId', 'The city is not valid.');
  const availableBy = text(raw.availableBy);
  if (availableBy !== null && !ISO_DATE.test(availableBy))
    throw new SearchValidationError(
      'availableBy',
      'Use a date such as 2027-03-01.',
    );

  const sortValue = text(raw.sort) ?? 'newest';
  if (!(SORT_OPTIONS as readonly string[]).includes(sortValue))
    throw new SearchValidationError('sort', 'Choose a known sort order.');
  const radiusRaw = text(raw.radiusKm);
  const radius = radiusRaw === null ? null : Number(radiusRaw);
  if (
    radius !== null &&
    !(RADIUS_OPTIONS_KM as readonly number[]).includes(radius)
  ) {
    throw new SearchValidationError(
      'radiusKm',
      'Choose a radius of 1, 2, 5, or 10 km.',
    );
  }
  const latitude = decimal('latitude', raw.latitude, -90, 90);
  const longitude = decimal('longitude', raw.longitude, -180, 180);
  if (radius !== null && (latitude === null || longitude === null)) {
    throw new SearchValidationError(
      'radiusKm',
      'A radius needs the landmark location.',
    );
  }
  const sort = sortValue as SortOption;
  if (sort === 'distance' && radius === null)
    throw new SearchValidationError(
      'sort',
      'Sorting by distance needs a radius search.',
    );

  const minRent = money('minRent', raw.minRent);
  const maxRent = money('maxRent', raw.maxRent);
  if (
    minRent !== null &&
    maxRent !== null &&
    Number(minRent) > Number(maxRent)
  ) {
    throw new SearchValidationError(
      'maxRent',
      'The maximum rent is below the minimum.',
    );
  }

  return {
    q: text(raw.q),
    cityId,
    propertyType: propertyType as PropertyType | null,
    furnished: furnished as FurnishedStatus | null,
    minRent,
    maxRent,
    minBedrooms: integer('minBedrooms', raw.minBedrooms, 0, 50),
    minBathrooms: integer('minBathrooms', raw.minBathrooms, 0, 50),
    availableBy,
    latitude,
    longitude,
    radiusKm: radius as SearchFilters['radiusKm'],
    sort,
    limit: integer('limit', raw.limit, 1, 50) ?? 20,
    offset: integer('offset', raw.offset, 0, 100000) ?? 0,
  };
}

/** Degrees of latitude and longitude that cover a circle of `radiusKm`. Used to narrow the query before the exact distance check. */
export function boundingBox(
  latitude: number,
  longitude: number,
  radiusKm: number,
): { latMin: number; latMax: number; lngMin: number; lngMax: number } {
  const latDelta = radiusKm / 110.574;
  const lngDelta = radiusKm / (111.32 * Math.cos((latitude * Math.PI) / 180));
  return {
    latMin: latitude - latDelta,
    latMax: latitude + latDelta,
    lngMin: longitude - lngDelta,
    lngMax: longitude + lngDelta,
  };
}
