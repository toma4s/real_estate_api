import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Pool } from 'pg';
import {
  EmbeddedDatabase,
  startEmbeddedDatabase,
} from './support/embedded-database.js';

/**
 * Loads the full database/schema.sql into a fresh PostgreSQL instance. This checks that the
 * DDL, constraints, and seed data run without errors. PostGIS is not required.
 */
describe('database/schema.sql', () => {
  let database: EmbeddedDatabase;
  let pool: Pool;

  beforeAll(async () => {
    database = await startEmbeddedDatabase(
      fileURLToPath(new URL('../../database/schema.sql', import.meta.url)),
    );
    pool = new Pool({ connectionString: database.connectionString, max: 1 });
  }, 180_000);

  afterAll(async () => {
    await pool?.end();
    await database?.stop();
  }, 60_000);

  it('creates plain coordinate columns instead of PostGIS geography', async () => {
    const result = await pool.query<{
      table_name: string;
      column_name: string;
    }>(
      `SELECT table_name, column_name FROM information_schema.columns
        WHERE column_name IN ('latitude', 'longitude', 'location', 'home_latitude', 'home_longitude')
          AND table_schema IN ('property', 'identity')
        ORDER BY table_name, column_name`,
    );
    const columns = result.rows.map((r) => `${r.table_name}.${r.column_name}`);
    expect(columns).toEqual([
      'agent_profiles.home_latitude',
      'agent_profiles.home_longitude',
      'cities.latitude',
      'cities.longitude',
      'properties.latitude',
      'properties.longitude',
    ]);
  });

  it('loads the seed cities with their coordinates', async () => {
    const result = await pool.query<{
      name: string;
      latitude: string;
      longitude: string;
    }>(
      `SELECT name, latitude::text, longitude::text FROM property.cities ORDER BY name`,
    );
    expect(result.rows).toEqual([
      { name: 'Bengaluru', latitude: '12.971600', longitude: '77.594600' },
      { name: 'Kochi', latitude: '9.931200', longitude: '76.267300' },
      {
        name: 'Thiruvananthapuram',
        latitude: '8.524100',
        longitude: '76.936600',
      },
    ]);
  });

  it('rejects a published property without coordinates', async () => {
    const sql = `
      INSERT INTO identity.users (id, email, password_hash, full_name, status)
      VALUES ('00000000-0000-0000-0000-0000000000a1', 'schema.check@example.invalid', 'x', 'Schema Check', 'ACTIVE');
      INSERT INTO property.properties (
        id, property_code, owner_user_id, name, property_type, address_line1, city, state, country_code,
        postal_code, bedrooms, bathrooms, area_value, area_unit, furnished_status, rent_amount,
        security_deposit, currency, available_from, status, published_at)
      VALUES (
        '00000000-0000-0000-0000-0000000000b1', 'PRP-SCHEMA01', '00000000-0000-0000-0000-0000000000a1',
        'Check', 'APARTMENT', '1 Road', 'Kochi', 'Kerala', 'IN', '682011', 1, 1, 100, 'SQFT',
        'UNFURNISHED', 1000, 0, 'INR', '2027-01-01', 'PUBLISHED', now());`;
    await expect(pool.query(sql)).rejects.toThrow(
      /ck_properties__published_has_location/,
    );
  });
});
