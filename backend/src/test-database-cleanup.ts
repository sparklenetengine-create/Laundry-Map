import type { Pool, PoolClient } from 'pg';

export async function withTestDatabaseCleanup(pool: Pool, cleanup: (client: PoolClient) => Promise<void>) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query('ALTER TABLE ledger_entries DISABLE TRIGGER prevent_ledger_update');
    await client.query('ALTER TABLE admin_audit_log DISABLE TRIGGER prevent_admin_audit_update');
    await cleanup(client);
    await client.query('ALTER TABLE admin_audit_log ENABLE TRIGGER prevent_admin_audit_update');
    await client.query('ALTER TABLE ledger_entries ENABLE TRIGGER prevent_ledger_update');
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}
