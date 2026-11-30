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
       ON CONFLICT (email) DO UPDATE SET
         full_name = EXCLUDED.full_name, phone = EXCLUDED.phone,
         password_hash = EXCLUDED.password_hash, role = EXCLUDED.role, is_active = TRUE
       RETURNING id`,
      [user.name, user.email, user.phone, passwordHash, user.role],
    );
    userIds.set(user.role, result.rows[0].id);
  }

  const vendor = await client.query<{ id: string }>(
    `INSERT INTO vendors (user_id, business_name, address, location, approval_status, is_active)
     VALUES ($1, 'Karu Clean & Press', 'Karu Central, Abuja', ST_SetSRID(ST_MakePoint(7.6031, 8.9912), 4326)::geography, 'ACTIVE', TRUE)
     ON CONFLICT (user_id) DO UPDATE SET
       business_name = EXCLUDED.business_name, address = EXCLUDED.address,
       approval_status = 'ACTIVE', is_active = TRUE, capacity_status = 'OPEN'
     RETURNING id`,
    [userIds.get('VENDOR')],
  );
  await client.query(
    `INSERT INTO vendor_service_prices (vendor_id, service, price_kobo)
     VALUES
       ($1, 'WASH_AND_FOLD', 250000), ($1, 'EXPRESS_6H', 400000),
       ($1, 'DRY_CLEANING', 500000), ($1, 'DUVET_BEDDING', 600000),
       ($1, 'IRONING', 150000), ($1, 'IRONING_ONLY', 120000)
     ON CONFLICT (vendor_id, service) DO UPDATE SET price_kobo = EXCLUDED.price_kobo`,
    [vendor.rows[0].id],
  );
  await client.query(
    `INSERT INTO couriers (user_id, verification_status, availability_status, vehicle_type, service_zone)
     VALUES ($1, 'VERIFIED', 'OFFLINE', 'Motorcycle', 'Karu')
     ON CONFLICT (user_id) DO UPDATE SET
       verification_status = 'VERIFIED', availability_status = 'OFFLINE',
       vehicle_type = 'Motorcycle', service_zone = 'Karu', updated_at = NOW()`,
    [userIds.get('COURIER')],
  );

  const activeOrder = await client.query<{ id: string }>(
    `INSERT INTO orders (
       seed_key, customer_id, vendor_id, pickup_address, pickup_location,
       delivery_address, delivery_location, subtotal_kobo, commission_kobo,
       delivery_fee_kobo, courier_fee_kobo, platform_fee_kobo, vendor_net_kobo,
       status, payment_status, vendor_accepted_at
     ) VALUES (
       'seed-corridor-order-1', $1, $2, 'Karu Central, Abuja',
       ST_SetSRID(ST_MakePoint(7.6031, 8.9912), 4326)::geography,
       'Mararaba Market, Nasarawa', ST_SetSRID(ST_MakePoint(7.5736, 8.9939), 4326)::geography,
       250000, 37500, 150000, 150000, 37500, 212500,
       'CREATED', 'PAID', NOW()
     )
     ON CONFLICT (seed_key) DO UPDATE SET seed_key = EXCLUDED.seed_key
     RETURNING id`,
    [userIds.get('CUSTOMER'), vendor.rows[0].id],
  );
  await client.query('DELETE FROM order_items WHERE order_id = $1', [activeOrder.rows[0].id]);
  await client.query(
    `INSERT INTO order_items (order_id, service, quantity, unit_price_kobo)
     VALUES ($1, 'WASH_AND_FOLD', 1, 250000)`,
    [activeOrder.rows[0].id],
  );
  await client.query(
    `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
     VALUES ($1, 'PAYSTACK', 'seed-corridor-order-1', 400000, 'SUCCESS')
     ON CONFLICT (provider, provider_reference) DO UPDATE SET status = 'SUCCESS', updated_at = NOW()`,
    [activeOrder.rows[0].id],
  );
  await client.query(
    `INSERT INTO order_status_history (order_id, status, changed_by)
     SELECT $1, 'CREATED', $2 WHERE NOT EXISTS (
       SELECT 1 FROM order_status_history WHERE order_id = $1 AND status = 'CREATED'
     )`,
    [activeOrder.rows[0].id, userIds.get('CUSTOMER')],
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
