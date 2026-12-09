import { Injectable } from '@nestjs/common';
import { DatabaseService } from '../../../database/database.service.js';
import { boundingBox } from '../domain/search-params.js';
import type { SearchFilters } from '../domain/search-params.js';
import type {
  ListingCard,
  ListingDetail,
  ListingRepository,
  PublicMediaItem,
  SearchResult,
} from '../ports/listing.repository.js';

/** Escapes the LIKE wildcards in user text, so a search for "100%" matches literally. */
function likePattern(text: string): string {
  return `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
}

/** Columns shared by search results and listing detail. Money and area are text to keep precision. */
const CARD_COLUMNS = `
  p.id, p.name, p.property_type, p.city, p.locality, p.rent_amount::text AS rent_amount, p.currency,
  p.bedrooms, p.bathrooms, p.area_value::text AS area_value, p.area_unit, p.furnished_status,
  to_char(p.available_from, 'YYYY-MM-DD') AS available_from, cover.id AS cover_media_id`;

const COVER_JOIN = `
  LEFT JOIN LATERAL (
    SELECT pm.id FROM property.property_media pm
      JOIN documents.file_objects f ON f.id = pm.file_id
     WHERE pm.property_id = p.id AND pm.is_cover AND pm.deleted_at IS NULL AND f.status = 'AVAILABLE'
     LIMIT 1
  ) cover ON true`;

interface CardRow {
  id: string;
  name: string;
  property_type: ListingCard['propertyType'];
  city: string;
  locality: string | null;
  rent_amount: string;
  currency: string;
  bedrooms: number;
  bathrooms: number;
  area_value: string;
  area_unit: string;
  furnished_status: ListingCard['furnishedStatus'];
  available_from: string;
  cover_media_id: string | null;
  distance_km?: number | null;
  total?: string;
}

/** PostgreSQL adapter for public listings. Only PUBLISHED, undeleted properties are ever read. */
@Injectable()
export class PgListingRepository implements ListingRepository {
  constructor(private readonly db: DatabaseService) {}

  async search(filters: SearchFilters): Promise<SearchResult> {
    const params: unknown[] = [];
    const add = (value: unknown): string => {
      params.push(value);
      return `$${params.length}`;
    };
    const where: string[] = [`p.status = 'PUBLISHED'`, 'p.deleted_at IS NULL'];

    if (filters.q !== null) {
      const term = add(filters.q);
      const like = add(likePattern(filters.q));
      where.push(`(
        p.search_vector @@ websearch_to_tsquery('english', platform.immutable_unaccent(${term}))
        OR p.name ILIKE ${like} OR p.locality ILIKE ${like} OR p.city ILIKE ${like}
        OR EXISTS (SELECT 1 FROM property.city_aliases a WHERE a.city_id = p.city_id AND a.alias::text ILIKE ${like}))`);
    }
    if (filters.cityId !== null)
      where.push(`p.city_id = ${add(filters.cityId)}::uuid`);
    if (filters.propertyType !== null)
      where.push(`p.property_type = ${add(filters.propertyType)}`);
    if (filters.furnished !== null)
      where.push(`p.furnished_status = ${add(filters.furnished)}`);
    if (filters.minRent !== null)
      where.push(`p.rent_amount >= ${add(filters.minRent)}::numeric`);
    if (filters.maxRent !== null)
      where.push(`p.rent_amount <= ${add(filters.maxRent)}::numeric`);
    if (filters.minBedrooms !== null)
      where.push(`p.bedrooms >= ${add(filters.minBedrooms)}`);
    if (filters.minBathrooms !== null)
      where.push(`p.bathrooms >= ${add(filters.minBathrooms)}`);
    if (filters.availableBy !== null)
      where.push(`p.available_from <= ${add(filters.availableBy)}::date`);

    let distanceSelect = 'NULL::float8 AS distance_km';
    if (
      filters.latitude !== null &&
      filters.longitude !== null &&
      filters.radiusKm !== null
    ) {
      const box = boundingBox(
        filters.latitude,
        filters.longitude,
        filters.radiusKm,
      );
      where.push(
        `p.latitude BETWEEN ${add(box.latMin)} AND ${add(box.latMax)}`,
      );
      where.push(
        `p.longitude BETWEEN ${add(box.lngMin)} AND ${add(box.lngMax)}`,
      );
      const lat = add(filters.latitude);
      const lng = add(filters.longitude);
      // Great-circle distance (haversine), in kilometres.
      distanceSelect = `(6371 * 2 * asin(sqrt(
        power(sin(radians(p.latitude - ${lat}) / 2), 2) +
        cos(radians(${lat})) * cos(radians(p.latitude)) * power(sin(radians(p.longitude - ${lng}) / 2), 2)
      )))::float8 AS distance_km`;
    }

    const radiusFilter =
      filters.radiusKm !== null
        ? `WHERE distance_km <= ${add(filters.radiusKm)}`
        : '';
    const order =
      filters.sort === 'rent_asc'
        ? 'rent_sort ASC, id'
        : filters.sort === 'rent_desc'
          ? 'rent_sort DESC, id'
          : filters.sort === 'distance'
            ? 'distance_km ASC, id'
            : 'created_at DESC, id';
    const limit = add(filters.limit);
    const offset = add(filters.offset);

    const result = await this.db.pool.query<
      CardRow & { rent_amount: string; created_at: Date }
    >(
      `WITH matched AS (
         SELECT ${CARD_COLUMNS}, p.rent_amount AS rent_sort, p.created_at, ${distanceSelect}
           FROM property.properties p
           ${COVER_JOIN}
          WHERE ${where.join(' AND ')}
       ),
       ranked AS (
         SELECT matched.*, count(*) OVER ()::text AS total FROM matched ${radiusFilter}
       )
       SELECT ranked.* FROM ranked
        ORDER BY ${order}
        LIMIT ${limit} OFFSET ${offset}`,
      params,
    );
    const total = result.rows[0] ? Number(result.rows[0].total) : 0;
    return { items: result.rows.map(toCard), total };
  }

  async findListing(propertyId: string): Promise<ListingDetail | null> {
    const result = await this.db.pool.query<
      CardRow & {
        description: string | null;
        state: string;
        postal_code: string;
        latitude: number | null;
        longitude: number | null;
        published_at: Date | null;
      }
    >(
      `SELECT ${CARD_COLUMNS}, p.description, p.state, p.postal_code,
              round(p.latitude::numeric, 3)::float8 AS latitude, round(p.longitude::numeric, 3)::float8 AS longitude,
              p.published_at
         FROM property.properties p
         ${COVER_JOIN}
        WHERE p.id = $1 AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL`,
      [propertyId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      ...toCard(row),
      description: row.description,
      state: row.state,
      postalCode: row.postal_code,
      latitude: row.latitude,
      longitude: row.longitude,
      publishedAt: row.published_at ? row.published_at.toISOString() : null,
    };
  }

  async listPublicMedia(propertyId: string): Promise<PublicMediaItem[]> {
    const result = await this.db.pool.query<{
      id: string;
      category: string;
      room_label: string | null;
      is_cover: boolean;
      sort_order: number;
    }>(
      `SELECT pm.id, pm.category, pm.room_label, pm.is_cover, pm.sort_order
         FROM property.property_media pm
         JOIN documents.file_objects f ON f.id = pm.file_id
         JOIN property.properties p ON p.id = pm.property_id
        WHERE pm.property_id = $1 AND pm.deleted_at IS NULL AND f.status = 'AVAILABLE'
          AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL
        ORDER BY pm.is_cover DESC, pm.sort_order, pm.id`,
      [propertyId],
    );
    return result.rows.map((row) => ({
      id: row.id,
      category: row.category,
      roomLabel: row.room_label,
      isCover: row.is_cover,
      sortOrder: row.sort_order,
    }));
  }

  async findPublicMedia(
    propertyId: string,
    mediaId: string,
  ): Promise<{ storageKey: string; mimeType: string } | null> {
    const result = await this.db.pool.query<{
      storage_key: string;
      mime_type: string;
    }>(
      `SELECT f.storage_key, f.mime_type
         FROM property.property_media pm
         JOIN documents.file_objects f ON f.id = pm.file_id
         JOIN property.properties p ON p.id = pm.property_id
        WHERE pm.id = $2 AND pm.property_id = $1 AND pm.deleted_at IS NULL
          AND f.status = 'AVAILABLE' AND f.mime_type IS NOT NULL
          AND p.status = 'PUBLISHED' AND p.deleted_at IS NULL`,
      [propertyId, mediaId],
    );
    const row = result.rows[0];
    return row
      ? { storageKey: row.storage_key, mimeType: row.mime_type }
      : null;
  }
}

function toCard(row: CardRow & { rent_amount: string }): ListingCard {
  return {
    id: row.id,
    name: row.name,
    propertyType: row.property_type,
    city: row.city,
    locality: row.locality,
    rentAmount: row.rent_amount,
    currency: row.currency,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    areaValue: row.area_value,
    areaUnit: row.area_unit,
    furnishedStatus: row.furnished_status,
    availableFrom: row.available_from,
    coverMediaId: row.cover_media_id,
    distanceKm:
      row.distance_km === undefined || row.distance_km === null
        ? null
        : Number(row.distance_km),
  };
}
