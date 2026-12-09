import { Injectable } from '@nestjs/common';
import type { PoolClient } from 'pg';
import { DatabaseService } from '../../../database/database.service.js';
import type { PropertyStatus } from '../domain/property-status.js';
import type {
  AreaUnit,
  FurnishedStatus,
  PropertyType,
  PropertyView,
} from '../domain/property.model.js';
import {
  CityOption,
  CityRef,
  NewProperty,
  PropertyRepository,
  PropertyScope,
  PropertyWrite,
  StatusChange,
  StatusHistoryEntry,
} from '../ports/property.repository.js';

interface PropertyRow {
  id: string;
  property_code: string;
  owner_user_id: string;
  name: string;
  property_type: PropertyType;
  description: string | null;
  address_line1: string;
  address_line2: string | null;
  locality: string | null;
  city_id: string | null;
  city: string;
  state: string;
  country_code: string;
  postal_code: string;
  latitude: number | null;
  longitude: number | null;
  bedrooms: number;
  bathrooms: number;
  area_value: string;
  area_unit: AreaUnit;
  furnished_status: FurnishedStatus;
  rent_amount: string;
  security_deposit: string;
  currency: string;
  available_from: string;
  inspection_interval_months: number | null;
  status: PropertyStatus;
  previous_status: PropertyStatus | null;
  status_changed_at: Date;
  published_at: Date | null;
  version: number;
  created_at: Date;
  updated_at: Date;
  agent_user_id: string | null;
  agent_name: string | null;
}

/**
 * Columns read for a property. Numeric money values are cast to text so no precision is
 * lost, and the date is formatted in SQL so the server time zone cannot shift it.
 * Coordinates are plain numeric columns (database/schema.sql). They are cast to float8 here.
 */
const PROPERTY_SELECT = `
  SELECT p.id,
         p.property_code,
         p.owner_user_id,
         p.name,
         p.property_type,
         p.description,
         p.address_line1,
         p.address_line2,
         p.locality,
         p.city_id,
         p.city,
         p.state,
         p.country_code,
         p.postal_code,
         p.latitude::float8 AS latitude,
         p.longitude::float8 AS longitude,
         p.bedrooms,
         p.bathrooms,
         p.area_value::text AS area_value,
         p.area_unit,
         p.furnished_status,
         p.rent_amount::text AS rent_amount,
         p.security_deposit::text AS security_deposit,
         p.currency,
         to_char(p.available_from, 'YYYY-MM-DD') AS available_from,
         p.inspection_interval_months,
         p.status,
         p.previous_status,
         p.status_changed_at,
         p.published_at,
         p.version,
         p.created_at,
         p.updated_at,
         ag.agent_user_id,
         ag.agent_name
    FROM property.properties p
    LEFT JOIN LATERAL (
      SELECT a.agent_user_id, u.full_name AS agent_name
        FROM property.property_agent_assignments a
        JOIN identity.users u ON u.id = a.agent_user_id
       WHERE a.property_id = p.id AND a.status = 'ACTIVE'
       LIMIT 1
    ) ag ON true`;

/**
 * PostgreSQL adapter for PropertyRepository. Targets property.* defined in database/schema.sql.
 * Writes that change status also write the status history row in the same transaction.
 */
@Injectable()
export class PgPropertyRepository implements PropertyRepository {
  constructor(private readonly db: DatabaseService) {}

  async findCity(cityId: string): Promise<CityRef | null> {
    const result = await this.db.pool.query<{
      id: string;
      name: string;
      state: string;
      country_code: string;
      region_id: string;
    }>(
      `SELECT id, name, state, country_code, region_id FROM property.cities WHERE id = $1`,
      [cityId],
    );
    const row = result.rows[0];
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      state: row.state,
      countryCode: row.country_code,
      regionId: row.region_id,
    };
  }

  async insertProperty(
    input: NewProperty,
    actorUserId: string,
  ): Promise<PropertyView> {
    await this.db.transaction(async (client: PoolClient) => {
      await client.query(
        `INSERT INTO property.properties (
           id, property_code, owner_user_id, name, property_type, description,
           address_line1, address_line2, locality, city_id, city, state, country_code, postal_code,
           latitude, longitude, bedrooms, bathrooms, area_value, area_unit, furnished_status,
           rent_amount, security_deposit, currency, available_from, status, inspection_interval_months)
         VALUES (
           $1, $2, $3, $4, $5, $6,
           $7, $8, $9, $10, $11, $12, $13, $14,
           $26::numeric, $27::numeric,
           $15, $16, $17::numeric, $18, $19,
           $20::numeric, $21::numeric, $22, $23::date, $24, $25)`,
        [
          input.id,
          input.propertyCode,
          input.ownerUserId,
          input.name,
          input.propertyType,
          input.description,
          input.addressLine1,
          input.addressLine2,
          input.locality,
          input.cityId,
          input.city,
          input.state,
          input.countryCode,
          input.postalCode,
          input.bedrooms,
          input.bathrooms,
          input.areaValue,
          input.areaUnit,
          input.furnishedStatus,
          input.rentAmount,
          input.securityDeposit,
          input.currency,
          input.availableFrom,
          'DRAFT',
          input.inspectionIntervalMonths,
          input.latitude,
          input.longitude,
        ],
      );
      await client.query(
        `INSERT INTO property.property_status_history (property_id, from_status, to_status, changed_by_user_id)
         VALUES ($1, NULL, 'DRAFT', $2)`,
        [input.id, actorUserId],
      );
    });
    const created = await this.findProperty(input.id);
    if (!created) throw new Error('Property disappeared after insert');
    return created;
  }

  async findProperty(propertyId: string): Promise<PropertyView | null> {
    const result = await this.db.pool.query<PropertyRow>(
      `${PROPERTY_SELECT} WHERE p.id = $1 AND p.deleted_at IS NULL`,
      [propertyId],
    );
    return result.rows[0] ? toView(result.rows[0]) : null;
  }

  async listProperties(
    scope: PropertyScope,
    filter: { status?: PropertyStatus; limit: number; offset: number },
  ): Promise<PropertyView[]> {
    const clauses: string[] = ['p.deleted_at IS NULL'];
    const params: unknown[] = [];
    if (scope.kind === 'OWNER') {
      params.push(scope.ownerUserId);
      clauses.push(`p.owner_user_id = $${params.length}`);
    } else if (scope.kind === 'AGENT') {
      params.push(scope.agentUserId);
      clauses.push(
        `EXISTS (SELECT 1 FROM property.property_agent_assignments a
                  WHERE a.property_id = p.id AND a.status = 'ACTIVE' AND a.agent_user_id = $${params.length})`,
      );
    }
    if (filter.status) {
      params.push(filter.status);
      clauses.push(`p.status = $${params.length}`);
    }
    params.push(filter.limit, filter.offset);
    const result = await this.db.pool.query<PropertyRow>(
      `${PROPERTY_SELECT}
        WHERE ${clauses.join(' AND ')}
        ORDER BY p.created_at DESC, p.id
        LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    return result.rows.map(toView);
  }

  async updateProperty(
    propertyId: string,
    write: PropertyWrite,
    expectedVersion: number,
  ): Promise<PropertyView | null> {
    const result = await this.db.pool.query(
      `UPDATE property.properties
          SET name = $3,
              property_type = $4,
              description = $5,
              address_line1 = $6,
              address_line2 = $7,
              locality = $8,
              city_id = $9,
              city = $10,
              state = $11,
              country_code = $12,
              postal_code = $13,
              latitude = $14::numeric,
              longitude = $15::numeric,
              bedrooms = $16,
              bathrooms = $17,
              area_value = $18::numeric,
              area_unit = $19,
              furnished_status = $20,
              rent_amount = $21::numeric,
              security_deposit = $22::numeric,
              currency = $23,
              available_from = $24::date,
              inspection_interval_months = $25,
              version = version + 1,
              updated_at = now()
        WHERE id = $1 AND version = $2 AND deleted_at IS NULL
        RETURNING id`,
      [
        propertyId,
        expectedVersion,
        write.name,
        write.propertyType,
        write.description,
        write.addressLine1,
        write.addressLine2,
        write.locality,
        write.cityId,
        write.city,
        write.state,
        write.countryCode,
        write.postalCode,
        write.latitude,
        write.longitude,
        write.bedrooms,
        write.bathrooms,
        write.areaValue,
        write.areaUnit,
        write.furnishedStatus,
        write.rentAmount,
        write.securityDeposit,
        write.currency,
        write.availableFrom,
        write.inspectionIntervalMonths,
      ],
    );
    if ((result.rowCount ?? 0) === 0) return null;
    return this.findProperty(propertyId);
  }

  async changeStatus(change: StatusChange): Promise<PropertyView | null> {
    const changed = await this.db.transaction(async (client: PoolClient) => {
      const update = await client.query(
        `UPDATE property.properties
            SET status = $3,
                previous_status = $4,
                status_changed_at = now(),
                published_at = COALESCE($5, published_at),
                version = version + 1,
                updated_at = now()
          WHERE id = $1 AND version = $2 AND status = $6 AND deleted_at IS NULL
          RETURNING id`,
        [
          change.propertyId,
          change.expectedVersion,
          change.to,
          change.previousStatus,
          change.publishedAt,
          change.from,
        ],
      );
      if ((update.rowCount ?? 0) === 0) return false;
      await client.query(
        `INSERT INTO property.property_status_history
           (property_id, from_status, to_status, changed_by_user_id, reason)
         VALUES ($1, $2, $3, $4, $5)`,
        [
          change.propertyId,
          change.from,
          change.to,
          change.actorUserId,
          change.reason,
        ],
      );
      return true;
    });
    return changed ? this.findProperty(change.propertyId) : null;
  }

  async softDeleteDraft(
    propertyId: string,
    expectedVersion: number,
  ): Promise<boolean> {
    return this.db.transaction(async (client: PoolClient) => {
      const update = await client.query(
        `UPDATE property.properties
            SET deleted_at = now(), version = version + 1, updated_at = now()
          WHERE id = $1 AND version = $2 AND status = 'DRAFT' AND deleted_at IS NULL
          RETURNING id`,
        [propertyId, expectedVersion],
      );
      if ((update.rowCount ?? 0) === 0) return false;
      await client.query(
        `UPDATE property.property_agent_assignments
            SET status = 'ENDED', ended_at = now(), ended_reason = 'PROPERTY_DEACTIVATED'
          WHERE property_id = $1 AND status = 'ACTIVE'`,
        [propertyId],
      );
      return true;
    });
  }

  async listStatusHistory(propertyId: string): Promise<StatusHistoryEntry[]> {
    const result = await this.db.pool.query<{
      from_status: PropertyStatus | null;
      to_status: PropertyStatus;
      changed_by_user_id: string | null;
      changed_at: Date;
      reason: string | null;
    }>(
      `SELECT from_status, to_status, changed_by_user_id, changed_at, reason
         FROM property.property_status_history
        WHERE property_id = $1
        ORDER BY changed_at, id`,
      [propertyId],
    );
    return result.rows.map((row) => ({
      fromStatus: row.from_status,
      toStatus: row.to_status,
      changedByUserId: row.changed_by_user_id,
      changedAt: row.changed_at.toISOString(),
      reason: row.reason,
    }));
  }

  async listCities(): Promise<CityOption[]> {
    const result = await this.db.pool.query<{
      id: string;
      name: string;
      state: string;
      country_code: string;
    }>(
      `SELECT id, name, state, country_code FROM property.cities ORDER BY country_code, state, name`,
    );
    return result.rows.map((row) => ({
      id: row.id,
      name: row.name,
      state: row.state,
      countryCode: row.country_code,
    }));
  }

  async hasAvailableCover(propertyId: string): Promise<boolean> {
    const result = await this.db.pool.query(
      `SELECT 1
         FROM property.property_media pm
         JOIN documents.file_objects f ON f.id = pm.file_id
        WHERE pm.property_id = $1 AND pm.is_cover AND pm.deleted_at IS NULL AND f.status = 'AVAILABLE'`,
      [propertyId],
    );
    return (result.rowCount ?? 0) > 0;
  }
}

function toView(row: PropertyRow): PropertyView {
  return {
    id: row.id,
    propertyCode: row.property_code,
    ownerUserId: row.owner_user_id,
    name: row.name,
    propertyType: row.property_type,
    description: row.description,
    addressLine1: row.address_line1,
    addressLine2: row.address_line2,
    locality: row.locality,
    cityId: row.city_id ?? '',
    city: row.city,
    state: row.state,
    countryCode: row.country_code,
    postalCode: row.postal_code,
    latitude: row.latitude,
    longitude: row.longitude,
    bedrooms: row.bedrooms,
    bathrooms: row.bathrooms,
    areaValue: row.area_value,
    areaUnit: row.area_unit,
    furnishedStatus: row.furnished_status,
    rentAmount: row.rent_amount,
    securityDeposit: row.security_deposit,
    currency: row.currency,
    availableFrom: row.available_from,
    inspectionIntervalMonths: row.inspection_interval_months,
    status: row.status,
    previousStatus: row.previous_status,
    statusChangedAt: row.status_changed_at.toISOString(),
    publishedAt: row.published_at ? row.published_at.toISOString() : null,
    version: row.version,
    activeAgent:
      row.agent_user_id && row.agent_name
        ? { userId: row.agent_user_id, fullName: row.agent_name }
        : null,
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  };
}
