import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { z } from 'zod';
import { pool } from './db.js';

const registrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().regex(/^\+234[0-9]{10}$/),
  password: z.string().min(12).max(72),
});

const loginSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  password: z.string().min(1).max(72),
});

const partnerRegistrationSchema = z.object({
  fullName: z.string().trim().min(2).max(120),
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  phone: z.string().regex(/^\+234[0-9]{10}$/),
  password: z.string().min(12).max(72),
  businessName: z.string().trim().min(2).max(160).optional(),
  businessAddress: z.string().trim().min(5).max(500).optional(),
  latitude: z.number().min(-90).max(90).optional(),
  longitude: z.number().min(-180).max(180).optional(),
  vehicleType: z.string().trim().min(2).max(60).optional(),
  serviceZone: z.enum([
    'Karu', 'Mararaba', 'Nyanya', 'Lugbe', 'Utako', 'Garki', 'Wuse', 'Maitama', 'Kubwa', 'Gwarinpa',
    'Nasarawa', 'Abuja',
  ]).optional(),
});

function registrationToken(user: { id: string; role: string }, secret: string, expiresIn: string) {
  return jwt.sign({ role: user.role, registrationPending: user.role !== 'CUSTOMER' }, secret, {
    subject: user.id,
    expiresIn: expiresIn as jwt.SignOptions['expiresIn'],
  });
}

export async function registerCustomer(input: unknown, secret: string, expiresIn: string) {
  const data = registrationSchema.parse(input);
  const passwordHash = await bcrypt.hash(data.password, 12);
  const result = await pool.query<{ id: string; full_name: string; email: string; role: string }>(
    `INSERT INTO users (full_name, email, phone, password_hash, role)
     VALUES ($1, $2, $3, $4, 'CUSTOMER')
     RETURNING id, full_name, email, role`,
    [data.fullName, data.email, data.phone, passwordHash],
  );
  const user = result.rows[0];
  return { user, token: registrationToken(user, secret, expiresIn) };
}

export async function login(input: unknown, secret: string, expiresIn: string) {
  const data = loginSchema.parse(input);
  const result = await pool.query<{ id: string; full_name: string; email: string; role: string; password_hash: string }>(
    'SELECT id, full_name, email, role, password_hash FROM users WHERE email = $1 AND is_active = TRUE',
    [data.email],
  );
  const user = result.rows[0];
  const valid = await bcrypt.compare(data.password, user?.password_hash ?? '$2a$12$4Gx8ovRK5ZP/5AKjKB07juHIwPz7ycfYbHnZHRe9v9icGyvTrN.Uq');
  if (!user || !valid) throw new Error('INVALID_CREDENTIALS');
  if (user.role === 'VENDOR') {
    const vendor = await pool.query<{ approval_status: string }>(
      'SELECT approval_status FROM vendors WHERE user_id = $1',
      [user.id],
    );
    if (vendor.rows[0]?.approval_status !== 'ACTIVE') throw new Error('VENDOR_NOT_APPROVED');
  }
  if (user.role === 'COURIER') {
    const courier = await pool.query<{ verification_status: string }>(
      'SELECT verification_status FROM couriers WHERE user_id = $1',
      [user.id],
    );
    if (courier.rows[0]?.verification_status !== 'VERIFIED') throw new Error('COURIER_NOT_VERIFIED');
  }
  const { password_hash: _passwordHash, ...safeUser } = user;
  return { user: safeUser, token: jwt.sign({ role: user.role }, secret, { subject: user.id, expiresIn: expiresIn as jwt.SignOptions['expiresIn'] }) };
}

export async function registerVendor(input: unknown, secret: string, expiresIn: string) {
  const data = partnerRegistrationSchema.parse(input);
  if (!data.businessName || !data.businessAddress || data.latitude === undefined || data.longitude === undefined) {
    throw new Error('VENDOR_DETAILS_REQUIRED');
  }
  const passwordHash = await bcrypt.hash(data.password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const created = await client.query<{ id: string; full_name: string; email: string; role: string }>(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, 'VENDOR')
       RETURNING id, full_name, email, role`,
      [data.fullName, data.email, data.phone, passwordHash],
    );
    const user = created.rows[0];
    await client.query(
      `INSERT INTO vendors (user_id, business_name, address, location, approval_status)
       VALUES ($1, $2, $3, ST_SetSRID(ST_MakePoint($4, $5), 4326)::geography, 'PENDING_APPROVAL')`,
      [user.id, data.businessName, data.businessAddress, data.longitude, data.latitude],
    );
    await client.query('COMMIT');
    const profile = { ...user, approvalStatus: 'PENDING_APPROVAL' };
    return { user: profile, token: registrationToken(user, secret, expiresIn) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

export async function registerCourier(input: unknown, secret: string, expiresIn: string) {
  const data = partnerRegistrationSchema.parse(input);
  if (!data.vehicleType || !data.serviceZone) throw new Error('COURIER_DETAILS_REQUIRED');
  const passwordHash = await bcrypt.hash(data.password, 12);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const created = await client.query<{ id: string; full_name: string; email: string; role: string }>(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, 'COURIER')
       RETURNING id, full_name, email, role`,
      [data.fullName, data.email, data.phone, passwordHash],
    );
    const user = created.rows[0];
    await client.query(
      `INSERT INTO couriers (user_id, verification_status, availability_status, vehicle_type, service_zone)
       VALUES ($1, 'PENDING_APPROVAL', 'OFFLINE', $2, $3)`,
      [user.id, data.vehicleType, data.serviceZone],
    );
    await client.query('COMMIT');
    const profile = { ...user, verificationStatus: 'PENDING_APPROVAL', vehicleType: data.vehicleType, serviceZone: data.serviceZone };
    return { user: profile, token: registrationToken(user, secret, expiresIn) };
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}