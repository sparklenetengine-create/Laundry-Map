import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { pool } from '../db.js';

const seedEnvironment = z.object({
  SEED_PASSWORD: z.string().min(12).max(72),
  NODE_ENV: z.string().optional(),
}).safeParse(process.env);

if (!seedEnvironment.success) {
  throw new Error('Set SEED_PASSWORD to a password of at least 12 characters before running the seed script.');
}
if (seedEnvironment.data.NODE_ENV === 'production') {
  throw new Error('The sample-account seed script cannot run in production.');
}

const passwordHash = await bcrypt.hash(seedEnvironment.data.SEED_PASSWORD, 12);
const users = [
  { role: 'CUSTOMER', name: 'Laundry Map Customer', email: 'customer@laundry-map.test', phone: '+2348000000201' },
  { role: 'VENDOR', name: 'Karu Clean & Press', email: 'vendor@laundry-map.test', phone: '+2348000000202' },
  { role: 'COURIER', name: 'Laundry Map Courier', email: 'courier@laundry-map.test', phone: '+2348000000203' },
  { role: 'ADMIN', name: 'Laundry Map Operations', email: 'admin@laundry-map.test', phone: '+2348000000204' },
] as const;

const client = await pool.connect();
try {
  await client.query('BEGIN');
  const userIds = new Map<string, string>();
  for (const user of users) {
    const result = await client.query<{ id: string }>(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, $5::user_role)
       ON CONFLICT (email) DO UPDATE SET email = EXCLUDED.email
       RETURNING id`,
      [user.name, user.email, user.phone, passwordHash, user.role],
    );
    userIds.set(user.role, result.rows[0].id);
  }

  const vendor = await client.query<{ id: string }>(
    `INSERT INTO vendors (user_id, business_name, address, location, approval_status, is_active)
     VALUES ($1, 'Karu Clean & Press', 'Karu Central, Abuja', ST_SetSRID(ST_MakePoint(7.6031, 8.9912), 4326)::geography, 'ACTIVE', TRUE)
     ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id
     RETURNING id`,
    [userIds.get('VENDOR')],
  );
  await client.query(
    `INSERT INTO vendor_service_prices (vendor_id, service, price_kobo)
     VALUES ($1, 'WASH_AND_FOLD', 250000), ($1, 'DRY_CLEANING', 500000), ($1, 'IRONING', 150000)
     ON CONFLICT (vendor_id, service) DO NOTHING`,
    [vendor.rows[0].id],
  );
  await client.query(
    `INSERT INTO couriers (user_id, verification_status, availability_status, vehicle_type, service_zone)
     VALUES ($1, 'VERIFIED', 'OFFLINE', 'Motorcycle', 'Karu')
     ON CONFLICT (user_id) DO UPDATE SET user_id = EXCLUDED.user_id`,
    [userIds.get('COURIER')],
  );
  await client.query('COMMIT');
  console.info(`Seeded customer@laundry-map.test, vendor@laundry-map.test, courier@laundry-map.test and admin@laundry-map.test`);
} catch (error) {
  await client.query('ROLLBACK');
  throw error;
} finally {
  client.release();
  await pool.end();
}
