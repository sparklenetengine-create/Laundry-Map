import pg from 'pg';
import { validateDatabaseEnvironment } from './db-config.js';
import { serializeError } from './error-serialization.js';
import { loadBackendEnvironment } from './load-env.js';

loadBackendEnvironment();

const { Pool } = pg;
const databaseConfig = validateDatabaseEnvironment();
const databaseHostname = new URL(databaseConfig.DATABASE_URL).hostname;
const isSupabaseDatabase = databaseHostname.endsWith('.supabase.co') || databaseHostname.endsWith('.pooler.supabase.com');

export const pool = new Pool({
  connectionString: databaseConfig.DATABASE_URL,
  max: 20,
  idleTimeoutMillis: 30_000,
  connectionTimeoutMillis: 5_000,
  ssl: databaseConfig.DATABASE_SSL === 'true'
    ? { rejectUnauthorized: !isSupabaseDatabase }
    : undefined,
});

pool.on('error', (error) => {
  console.error(JSON.stringify({ event: 'postgres_pool_error', err: serializeError(error) }));
});