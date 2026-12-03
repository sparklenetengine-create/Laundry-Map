import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { pool } from './db.js';

const migrationDirectory = new URL('../migrations/', import.meta.url);
const initialSchema = new URL('../db/001_init.sql', import.meta.url);
const migrationLock = 731904221;
const legacyMigrationChecksums: Record<string, string> = {
  '001_init.sql': '57d04aec6b5b1887ea80fec05809a59a0e509fda619319db7d003b7bc70d9b1e',
  '002_payment_reconciliation.sql': '74382bc7eb3b851e49e57db16c23b2ee2a6bda07728f551c3d9d5554fce8facf',
  '003_operations_refunds.sql': '625cfa61a2abff6911ddff3586404b2bd7ee9a6428570b18b6c82e3dd24385fb',
};

async function runMigrations() {
  const client = await pool.connect();
  try {
    const files = (await readdir(migrationDirectory)).filter((name) => /^\d{3}_[a-z0-9_]+\.sql$/.test(name)).sort();
    const requiredMigrations = [
      '002_payment_reconciliation.sql',
      '003_operations_refunds.sql',
      '004_admin_auth_hardening.sql',
      '005_marketplace_splits_ledger.sql',
      '006_courier_service_zone.sql',
      '007_corridor_zones.sql',
      '008_portal_features.sql',
    ];
    if (requiredMigrations.some((name, index) => files[index] !== name)) {
      throw new Error(`Database migrations must include the ordered sequence ${requiredMigrations.join(', ')}`);
    }
    const migrations = [
      { name: '001_init.sql', sql: await readFile(initialSchema, 'utf8') },
      ...await Promise.all(files.map(async (name) => ({ name, sql: await readFile(new URL(name, migrationDirectory), 'utf8') }))),
    ];

    for (const migration of migrations) {
      const checksum = createHash('sha256').update(migration.sql).digest('hex');
      await client.query('BEGIN');
      try {
        await client.query('SELECT pg_advisory_xact_lock($1)', [migrationLock]);
        await client.query(`CREATE TABLE IF NOT EXISTS laundry_map_schema_migrations (
          name TEXT PRIMARY KEY,
          sha256 CHAR(64) NOT NULL,
          applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        )`);
        const appliedResult = await client.query<{ sha256: string }>(
          'SELECT sha256 FROM laundry_map_schema_migrations WHERE name = $1',
          [migration.name],
        );
        const priorChecksum = appliedResult.rows[0]?.sha256.trim();
        if (priorChecksum) {
          if (priorChecksum !== checksum) {
            if (priorChecksum !== legacyMigrationChecksums[migration.name]) {
              throw new Error(`Applied migration was modified: ${migration.name}`);
            }
            await client.query(
              'UPDATE laundry_map_schema_migrations SET sha256 = $2 WHERE name = $1',
              [migration.name, checksum],
            );
          }
          await client.query('COMMIT');
          continue;
        }

        if (migration.name === '001_init.sql') {
          const existingSchema = await client.query<{ exists: boolean }>(`SELECT
            to_regclass('public.users') IS NOT NULL
            AND to_regclass('public.vendors') IS NOT NULL
            AND to_regclass('public.orders') IS NOT NULL
            AND to_regclass('public.order_items') IS NOT NULL
            AND to_regclass('public.order_status_history') IS NOT NULL
            AND to_regclass('public.payments') IS NOT NULL
            AND to_regclass('public.courier_locations') IS NOT NULL
            AND to_regclass('public.vendor_service_prices') IS NOT NULL AS exists`);
          if (existingSchema.rows[0].exists) {
            await client.query('INSERT INTO laundry_map_schema_migrations (name, sha256) VALUES ($1, $2)', [migration.name, checksum]);
            await client.query('COMMIT');
            continue;
          }
        }

        await client.query(migration.sql);
        await client.query('INSERT INTO laundry_map_schema_migrations (name, sha256) VALUES ($1, $2)', [migration.name, checksum]);
        await client.query('COMMIT');
        console.info(JSON.stringify({ event: 'database_migration_applied', migration: migration.name }));
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    }
  } finally {
    client.release();
  }
}

try {
  await runMigrations();
} finally {
  await pool.end();
}