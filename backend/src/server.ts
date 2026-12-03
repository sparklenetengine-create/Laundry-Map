import cors, { type CorsOptions } from 'cors';
import express, { type NextFunction, type Request, type Response } from 'express';
import type { ParamsDictionary } from 'express-serve-static-core';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';
import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { Server } from 'socket.io';
import { Redis } from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import jwt, { type JwtPayload } from 'jsonwebtoken';
import type { ParsedQs } from 'qs';
import { z } from 'zod';
import { pool } from './db.js';
import { acceptVendorOrder, completeDelivery, confirmOperationsRefund, createOrder, expireUnacceptedPaidOrders, getOrderForActor, listCustomerOrders, listVendorOrders, transitionOrder } from './orders.js';
import { isOrderStatus } from './order-state-machine.js';
import { login, registerCourier, registerCustomer, registerVendor } from './auth.js';
import { assignCourier, listCourierJobs, listVendors } from './orders.js';
import { config } from './config.js';
import { nairaToKobo, parsePaymentEvent, processPaymentEvent, verifyFlutterwaveSignature, verifyPaystackSignature } from './payment-events.js';
import { formatKoboAsNaira, insertBalancedLedgerPair } from './marketplace.js';
import { publicDatabaseFailure, serializeError } from './error-serialization.js';

const app = express();
const httpServer = createServer(app);
const jwtSecret = config.JWT_SECRET;
const corsOptions: CorsOptions = {
  origin: (origin, callback) => callback(null, config.isAllowedOrigin(origin)),
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Requested-With'],
};
app.set('trust proxy', config.TRUST_PROXY);
const io = new Server(httpServer, {
  cors: corsOptions,
  transports: config.socketTransports,
  cookie: config.production ? { name: 'io', httpOnly: true, sameSite: 'none', secure: true } : false,
  allowRequest: (request, callback) => {
    const origin = request.headers.origin;
    callback(null, config.isAllowedOrigin(origin));
  },
});
const isTestEnvironment = process.env.NODE_ENV === 'test';
const isIntegrationTestEnvironment = process.env.RUN_INTEGRATION_TESTS === 'true';
const useRedisAdapter = !isTestEnvironment || isIntegrationTestEnvironment;
const redis = new Redis(process.env.REDIS_URL!, { maxRetriesPerRequest: null, lazyConnect: !useRedisAdapter });
const redisSub = redis.duplicate();
redis.on('error', (error) => {
  console.error(JSON.stringify({ event: 'redis_connection_failed', err: serializeError(error) }));
});
redisSub.on('error', (error) => {
  console.error(JSON.stringify({ event: 'redis_subscriber_connection_failed', err: serializeError(error) }));
});
if (useRedisAdapter) {
  await Promise.all([redis.ping(), redisSub.ping()]);
  io.adapter(createAdapter(redis, redisSub));
}

interface AuthenticatedRequest<
  P = ParamsDictionary,
  ResBody = unknown,
  ReqBody = Record<string, unknown>,
  ReqQuery = ParsedQs,
> extends Request<P, ResBody, ReqBody, ReqQuery> {
  user?: { id: string; role: 'CUSTOMER' | 'VENDOR' | 'COURIER' | 'ADMIN'; registrationPending?: boolean };
};


function verifyToken(token: string) {
  const payload = jwt.verify(token, jwtSecret as string) as JwtPayload;
  if (typeof payload.sub !== 'string' || typeof payload.role !== 'string') throw new Error('Invalid token');
  if (!['CUSTOMER', 'VENDOR', 'COURIER', 'ADMIN'].includes(payload.role)) throw new Error('Invalid role');
  return {
    id: payload.sub,
    role: payload.role as AuthenticatedRequest['user'] extends infer U ? U extends { role: infer R } ? R : never : never,
    registrationPending: payload.registrationPending === true,
  };
}

io.use((socket, next) => {
  try {
    const token = socket.handshake.auth.token;
    if (typeof token !== 'string') return next(new Error('Authentication required'));
    const user = verifyToken(token);
    if (user.registrationPending) return next(new Error('Partner account is awaiting approval'));
    socket.data.user = user;
    next();
  } catch {
    next(new Error('Invalid authentication token'));
  }
});

io.on('connection', (socket) => {
  const user = socket.data.user as { id: string; role: string };
  socket.join(`user:${user.id}`);
  socket.join(`role:${user.role}`);
  socket.on('health:ping', (acknowledge?: (result: { timestamp: number }) => void) => {
    acknowledge?.({ timestamp: Date.now() });
  });
  socket.on('order:subscribe', async (orderId: unknown, acknowledge?: (result: { ok: boolean }) => void) => {
    if (typeof orderId !== 'string' || orderId.length > 64) return acknowledge?.({ ok: false });
    const order = await getOrderForActor(orderId, user.id, user.role);
    if (!order) return acknowledge?.({ ok: false });
    socket.join(`order:${orderId}`);
    acknowledge?.({ ok: true });
  });
  socket.on('driver:location', async (payload: unknown) => {
    if (user.role !== 'COURIER' || typeof payload !== 'object' || payload === null) return;
    const parsed = z.object({ orderId: z.string().uuid(), latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180) }).safeParse(payload);
    if (!parsed.success) return;
    const order = await getOrderForActor(parsed.data.orderId, user.id, user.role);
    if (!order) return;
    await pool.query(
      `INSERT INTO courier_locations (courier_id, order_id, location, recorded_at)
        VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, NOW())
        ON CONFLICT (courier_id, order_id) DO UPDATE
        SET location = EXCLUDED.location, recorded_at = NOW()`,
      [user.id, parsed.data.orderId, parsed.data.longitude, parsed.data.latitude],
    );
    socket.to(`order:${parsed.data.orderId}`).emit('driver:location', parsed.data);
  });
});

app.use(helmet());
app.use(cors(corsOptions));
app.options(/.*/, cors(corsOptions));
async function receivePaymentWebhook(provider: 'PAYSTACK' | 'FLUTTERWAVE', req: Request, res: Response) {
  if (!Buffer.isBuffer(req.body)) return res.sendStatus(400);
  const verified = provider === 'PAYSTACK'
    ? verifyPaystackSignature(req.body, req.header('x-paystack-signature'), process.env.PAYSTACK_WEBHOOK_SECRET ?? process.env.PAYSTACK_SECRET_KEY)
    : verifyFlutterwaveSignature(req.body, req.header('flutterwave-signature'), process.env.FLUTTERWAVE_SECRET_HASH);
  if (!verified) return res.sendStatus(401);
  const event = parsePaymentEvent(provider, req.body);
  if (!event) return res.status(400).json({ error: 'Invalid payment event' });
  const processed = await processPaymentEvent(provider, event, req.body);
  if (processed.result === 'confirmed' && processed.orderId && processed.customerId && processed.vendorUserId) {
    const order = await getOrderForActor(processed.orderId, processed.customerId, 'CUSTOMER');
    io.to(`user:${processed.customerId}`).emit('order:status', { id: processed.orderId, paymentStatus: 'PAID' });
    io.to(`user:${processed.vendorUserId}`).emit('order:created', order);
  } else if (processed.customerId && processed.orderId && processed.result === 'failed') {
    io.to(`user:${processed.customerId}`).emit('order:status', { id: processed.orderId, paymentStatus: 'FAILED' });
  } else if (processed.customerId && processed.orderId && processed.result === 'reconciliation_required') {
    io.to(`user:${processed.customerId}`).emit('order:status', { id: processed.orderId, paymentReconciliationRequired: true });
  }
  return res.sendStatus(200);
}

function createApiRateLimiter() {
  return rateLimit({
    windowMs: 60_000,
    limit: 120,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    handler: (_req, res) => res.status(429).json({ error: 'Too many requests; try again later' }),
  });
}

const paymentWebhookLimit = createApiRateLimiter();
app.post('/api/payments/paystack/webhook', paymentWebhookLimit, express.raw({ type: 'application/json', limit: '128kb' }), asyncHandler(async (req, res) => receivePaymentWebhook('PAYSTACK', req, res)));
app.post('/api/payments/flutterwave/webhook', paymentWebhookLimit, express.raw({ type: 'application/json', limit: '128kb' }), asyncHandler(async (req, res) => receivePaymentWebhook('FLUTTERWAVE', req, res)));
app.use(express.json({ limit: '32kb' }));
app.use('/api', createApiRateLimiter());

function authenticate(req: AuthenticatedRequest, res: Response, next: NextFunction, allowRegistrationPending = false) {
  try {
    const authorization = req.header('authorization');
    const cookieToken = typeof req.headers.cookie === 'string'
      ? req.headers.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith('laundry_map_access='))?.slice('laundry_map_access='.length)
      : undefined;
    const token = authorization?.startsWith('Bearer ') ? authorization.slice(7) : cookieToken;
    if (!token) return res.status(401).json({ error: 'Authentication required' });
    req.user = verifyToken(decodeURIComponent(token));
    if (req.user.registrationPending && !allowRegistrationPending) return res.status(403).json({ error: 'Partner account is awaiting approval' });
    next();
  } catch {
    res.status(401).json({ error: 'Invalid authentication token' });
  }
}

function setAccessCookie(res: Response, token: string) {
  res.cookie('laundry_map_access', token, {
    httpOnly: true,
    sameSite: config.production ? 'strict' : 'lax',
    secure: config.production,
    ...(config.production ? { domain: '.laundrymap.ng' } : {}),
    maxAge: 12 * 60 * 60 * 1000,
    path: '/',
  });
}

function asyncHandler<T extends Request = Request>(handler: (req: T, res: Response, next: NextFunction) => Promise<unknown>) {
  return (req: Request, res: Response, next: NextFunction) => {
    void handler(req as T, res, next).catch(next);
  };
}

async function requireAdmin(req: AuthenticatedRequest, res: Response) {
  if (req.user?.role !== 'ADMIN') {
    res.status(req.user ? 403 : 401).json({ error: 'Administrator account required' });
    return false;
  }
  return true;
}

async function recordAdminAudit(
  actorId: string,
  action: string,
  targetType: string,
  targetId: string,
  details: Record<string, unknown>,
  req: Request,
) {
  await pool.query(
    `INSERT INTO admin_audit_log (actor_id, actor_role, action, target_type, target_id, details, ip_address)
     VALUES ($1, 'ADMIN', $2, $3, $4, $5::JSONB, $6)`,
    [actorId, action, targetType, targetId, JSON.stringify(details), req.ip],
  );
}

app.get('/health/live', (_req, res) => res.json({ status: 'ok' }));
app.get('/health', (_req, res) => res.status(200).json({ status: 'ok' }));
app.get('/api/health', asyncHandler(async (_req, res) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ status: 'ok', db: 'connected', timestamp: new Date().toISOString() });
  } catch (error) {
    console.error(JSON.stringify({ event: 'database_health_check_failed', err: serializeError(error) }));
    res.status(503).json({ status: 'unavailable', db: 'disconnected', timestamp: new Date().toISOString() });
  }
}));
app.get('/health/ready', asyncHandler(async (_req, res) => {
  try {
    await Promise.all([pool.query('SELECT 1'), redis.ping()]);
    res.json({ status: 'ready' });
  } catch (error) {
    console.error(JSON.stringify({ event: 'service_readiness_check_failed', err: serializeError(error) }));
    res.status(503).json({ status: 'unavailable' });
  }
}));

app.post('/api/auth/register', asyncHandler(async (req, res) => {
  try {
    const requestedRole = z.enum(['CUSTOMER', 'VENDOR', 'COURIER']).safeParse(req.body?.role ?? 'CUSTOMER');
    if (!requestedRole.success) return res.status(400).json({ error: 'Select a customer, vendor, or courier account type' });
    const expiresIn = process.env.JWT_EXPIRES_IN ?? '15m';
    const result = requestedRole.data === 'CUSTOMER'
      ? await registerCustomer(req.body, jwtSecret as string, expiresIn)
      : requestedRole.data === 'VENDOR'
        ? await registerVendor(req.body, jwtSecret as string, expiresIn)
        : await registerCourier(req.body, jwtSecret as string, expiresIn);
    setAccessCookie(res, result.token);
    return res.status(requestedRole.data === 'CUSTOMER' ? 201 : 202).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid registration', details: error.flatten() });
    if (error instanceof Error && error.message === 'VENDOR_DETAILS_REQUIRED') return res.status(400).json({ error: 'Vendor business name, address, and corridor location are required' });
    if (error instanceof Error && error.message === 'COURIER_DETAILS_REQUIRED') return res.status(400).json({ error: 'Courier vehicle type and service zone are required' });
    if (error instanceof Error && 'code' in error && error.code === '23505') return res.status(409).json({ error: 'Email or phone already registered' });
    throw error;
  }
}));

app.post('/api/auth/register/vendor', asyncHandler(async (req, res) => {
  try {
    const result = await registerVendor(req.body, jwtSecret as string, process.env.JWT_EXPIRES_IN ?? '15m');
    setAccessCookie(res, result.token);
    return res.status(202).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid vendor registration', details: error.flatten() });
    if (error instanceof Error && error.message === 'VENDOR_DETAILS_REQUIRED') return res.status(400).json({ error: 'Vendor business details are required' });
    if (error instanceof Error && 'code' in error && error.code === '23505') return res.status(409).json({ error: 'Email or phone already registered' });
    throw error;
  }
}));

app.post('/api/auth/register/courier', asyncHandler(async (req, res) => {
  try {
    const result = await registerCourier(req.body, jwtSecret as string, process.env.JWT_EXPIRES_IN ?? '15m');
    setAccessCookie(res, result.token);
    return res.status(202).json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid courier registration', details: error.flatten() });
    if (error instanceof Error && error.message === 'COURIER_DETAILS_REQUIRED') return res.status(400).json({ error: 'Courier vehicle type and service zone are required' });
    if (error instanceof Error && 'code' in error && error.code === '23505') return res.status(409).json({ error: 'Email or phone already registered' });
    throw error;
  }
}));

app.post('/api/auth/login', asyncHandler(async (req, res) => {
  try {
    const result = await login(req.body, jwtSecret as string, process.env.JWT_EXPIRES_IN ?? '15m');
    setAccessCookie(res, result.token);
    return res.json(result);
  } catch (error) {
    if (error instanceof z.ZodError) return res.status(400).json({ error: 'Invalid login details' });
    if (error instanceof Error && error.message === 'INVALID_CREDENTIALS') return res.status(401).json({ error: 'Email or password is incorrect' });
    if (error instanceof Error && error.message === 'VENDOR_NOT_APPROVED') return res.status(403).json({ error: 'Vendor account is awaiting approval or is suspended' });
    if (error instanceof Error && error.message === 'COURIER_NOT_VERIFIED') return res.status(403).json({ error: 'Courier account is awaiting verification or is suspended' });
    throw error;
  }
}));

app.post('/api/auth/logout', (_req, res) => {
  res.clearCookie('laundry_map_access', {
    httpOnly: true,
    sameSite: config.production ? 'strict' : 'lax',
    secure: config.production,
    ...(config.production ? { domain: '.laundrymap.ng' } : {}),
    path: '/',
  });
  res.status(204).end();
});

app.get('/api/auth/me', (req, res, next) => authenticate(req as AuthenticatedRequest, res, next, true), asyncHandler(async (req: AuthenticatedRequest, res) => {
  const result = await pool.query<{ id: string; full_name: string; email: string; role: string; approvalStatus: string | null; verificationStatus: string | null; serviceZone: string | null }>(
    `SELECT u.id, u.full_name, u.email, u.role,
       v.approval_status AS "approvalStatus",
       c.verification_status AS "verificationStatus",
       c.service_zone AS "serviceZone"
     FROM users u
     LEFT JOIN vendors v ON v.user_id = u.id
     LEFT JOIN couriers c ON c.user_id = u.id
     WHERE u.id = $1 AND u.is_active = TRUE`,
    [req.user!.id],
  );
  if (!result.rows[0]) return res.status(401).json({ error: 'Account not active' });
  res.json({ user: result.rows[0] });
}));

app.get('/api/customer/addresses', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  const result = await pool.query(
    `SELECT id, label, address, latitude, longitude, is_default, created_at
     FROM customer_addresses WHERE customer_id = $1 ORDER BY is_default DESC, created_at DESC`,
    [req.user!.id],
  );
  res.json(result.rows);
}));

app.post('/api/customer/addresses', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  const parsed = z.object({
    label: z.string().trim().min(1).max(50),
    address: z.string().trim().min(5).max(500),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
    isDefault: z.boolean().default(false),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid address' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (parsed.data.isDefault) await client.query('UPDATE customer_addresses SET is_default = FALSE WHERE customer_id = $1', [req.user!.id]);
    const result = await client.query(
      `INSERT INTO customer_addresses (customer_id, label, address, latitude, longitude, is_default)
       VALUES ($1, $2, $3, $4, $5, $6)
       RETURNING id, label, address, latitude, longitude, is_default`,
      [req.user!.id, parsed.data.label, parsed.data.address, parsed.data.latitude, parsed.data.longitude, parsed.data.isDefault],
    );
    await client.query('COMMIT');
    res.status(201).json(result.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/vendors', asyncHandler(async (req, res) => {
  const parsed = z.object({ latitude: z.coerce.number().min(-90).max(90).default(8.9912), longitude: z.coerce.number().min(-180).max(180).default(7.6031) }).safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid coordinates' });
  res.json(await listVendors(parsed.data.latitude, parsed.data.longitude));
}));

app.get('/api/pricing', (_req, res) => {
  res.json({ deliveryFeeKobo: Number(config.COURIER_FEE_KOBO), currency: 'NGN' });
});

app.get(['/api/bank/resolve', '/api/payments/bank/resolve'], authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  const accountNumber = typeof req.query.account_number === 'string' ? req.query.account_number : '';
  const bankCode = typeof req.query.bank_code === 'string' ? req.query.bank_code : '';
  if (!/^\d{10}$/.test(accountNumber) || !/^\d{3,6}$/.test(bankCode)) {
    return res.status(400).json({ error: 'A valid account number and bank code are required' });
  }
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return res.status(503).json({ error: 'Paystack is not configured' });
  const response = await fetch(`https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(accountNumber)}&bank_code=${encodeURIComponent(bankCode)}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(10_000),
  });
  const payload = await response.json() as { status?: boolean; data?: { account_name?: string; account_number?: string } };
  if (!response.ok || payload.status !== true || !payload.data) {
    return res.status(502).json({ error: 'Unable to resolve bank account' });
  }
  res.json({
    account_name: payload.data.account_name,
    account_number_masked: `******${payload.data.account_number?.slice(-4) ?? ''}`,
  });
}));

app.post(['/api/subaccount', '/api/vendor/subaccount'], authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!['VENDOR', 'ADMIN'].includes(req.user!.role)) return res.status(403).json({ error: 'Approved vendor or administrator account required' });
  const parsed = z.object({
    bankCode: z.string().regex(/^\d{3,6}$/),
    accountNumber: z.string().regex(/^\d{10}$/),
    accountName: z.string().trim().min(2).max(160).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid subaccount details' });
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return res.status(503).json({ error: 'Paystack is not configured' });

  let vendorId: string;
  let businessName: string;
  if (req.user!.role === 'VENDOR') {
    const vendor = await pool.query<{ id: string; business_name: string; approval_status: string }>(
      'SELECT id, business_name, approval_status FROM vendors WHERE user_id = $1',
      [req.user!.id],
    );
    if (!vendor.rows[0] || vendor.rows[0].approval_status !== 'ACTIVE') return res.status(403).json({ error: 'Vendor account is not approved' });
    vendorId = vendor.rows[0].id;
    businessName = vendor.rows[0].business_name;
  } else {
    const vendorIdSchema = z.object({ vendorId: z.string().uuid() }).safeParse(req.body);
    if (!vendorIdSchema.success) return res.status(400).json({ error: 'vendorId is required for administrator subaccount setup' });
    const vendor = await pool.query<{ id: string; business_name: string }>('SELECT id, business_name FROM vendors WHERE id = $1', [vendorIdSchema.data.vendorId]);
    if (!vendor.rows[0]) return res.status(404).json({ error: 'Vendor not found' });
    vendorId = vendor.rows[0].id;
    businessName = vendor.rows[0].business_name;
  }

  const resolveResponse = await fetch(`https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(parsed.data.accountNumber)}&bank_code=${encodeURIComponent(parsed.data.bankCode)}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(10_000),
  });
  const resolved = await resolveResponse.json() as { status?: boolean; data?: { account_name?: string } };
  if (!resolveResponse.ok || resolved.status !== true || !resolved.data?.account_name) {
    return res.status(422).json({ error: 'Could not verify the Nigerian bank account' });
  }
  const accountName = parsed.data.accountName?.trim() || resolved.data.account_name;
  const createResponse = await fetch('https://api.paystack.co/subaccount', {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      business_name: businessName,
      settlement_bank: parsed.data.bankCode,
      account_number: parsed.data.accountNumber,
      percentage_charge: 0,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const created = await createResponse.json() as { status?: boolean; data?: { subaccount_code?: string } };
  if (!createResponse.ok || created.status !== true || !created.data?.subaccount_code) {
    return res.status(502).json({ error: 'Unable to create Paystack subaccount' });
  }
  await pool.query(
    `UPDATE vendors SET paystack_subaccount_code = $2, bank_code = $3,
       account_number = $4, account_name = $5, payout_status = 'VERIFIED', updated_at = NOW()
     WHERE id = $1`,
    [vendorId, created.data.subaccount_code, parsed.data.bankCode, parsed.data.accountNumber, accountName],
  );
  res.status(201).json({
    paystackSubaccountCode: created.data.subaccount_code,
    bankCode: parsed.data.bankCode,
    accountNumberMasked: `******${parsed.data.accountNumber.slice(-4)}`,
    accountName,
    payoutStatus: 'VERIFIED',
  });
}));

app.post('/api/payments/initialize', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  const parsed = z.object({ orderId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid order id' });
  const provider = z.enum(['PAYSTACK', 'FLUTTERWAVE']).default('PAYSTACK').safeParse(req.body?.provider);
  if (!provider.success) return res.status(400).json({ error: 'Unsupported payment provider' });
  const providerSecret = provider.data === 'PAYSTACK' ? process.env.PAYSTACK_SECRET_KEY : process.env.FLUTTERWAVE_SECRET_KEY;
  if (!providerSecret) return res.status(503).json({ error: `${provider.data === 'PAYSTACK' ? 'Paystack' : 'Flutterwave'} is not configured` });
  const reference = `lm_${parsed.data.orderId.replaceAll('-', '')}_${randomUUID().replaceAll('-', '').slice(0, 12)}`;
  let amountKobo: number;
  let customerEmail: string;
  let vendorSubaccountCode: string | null;
  let vendorNetKobo: number;
  const checkout = await pool.connect();
  try {
    await checkout.query('BEGIN');
    const lockedOrder = await checkout.query<{
      status: string;
      payment_status: string;
      subtotal_kobo: string;
      delivery_fee_kobo: string;
      platform_fee_kobo: string;
      vendor_net_kobo: string;
      vendor_id: string;
      paystack_subaccount_code: string | null;
    }>(
      `SELECT o.status, o.payment_status, o.subtotal_kobo, o.delivery_fee_kobo,
              o.platform_fee_kobo, o.vendor_net_kobo, o.vendor_id,
              v.paystack_subaccount_code
       FROM orders o JOIN vendors v ON v.id = o.vendor_id
       WHERE o.id = $1 AND o.customer_id = $2 FOR UPDATE`,
      [parsed.data.orderId, req.user.id],
    );
    if (!lockedOrder.rows[0]) {
      await checkout.query('ROLLBACK');
      return res.status(404).json({ error: 'Order not found' });
    }
    if (lockedOrder.rows[0].status !== 'CREATED' || !['PENDING', 'FAILED'].includes(lockedOrder.rows[0].payment_status)) {
      await checkout.query('ROLLBACK');
      return res.status(409).json({ error: 'Order is not available for payment' });
    }
    const activePayment = await checkout.query('SELECT 1 FROM payments WHERE order_id = $1 AND status = \'INITIALIZED\' LIMIT 1', [parsed.data.orderId]);
    if (activePayment.rows.length) {
      await checkout.query('ROLLBACK');
      return res.status(409).json({ error: 'A checkout is already active for this order' });
    }
    const customer = await checkout.query<{ email: string }>('SELECT email FROM users WHERE id = $1', [req.user.id]);
    if (!customer.rows[0]) {
      await checkout.query('ROLLBACK');
      return res.status(404).json({ error: 'Customer account not found' });
    }
    customerEmail = customer.rows[0].email;
    const subtotalKobo = BigInt(lockedOrder.rows[0].subtotal_kobo);
    const deliveryFeeKobo = BigInt(lockedOrder.rows[0].delivery_fee_kobo);
    const totalKobo = subtotalKobo + deliveryFeeKobo;
    if (totalKobo > BigInt(Number.MAX_SAFE_INTEGER)) throw new Error('INVALID_ORDER_TOTAL');
    amountKobo = Number(totalKobo);
    vendorNetKobo = Number(BigInt(lockedOrder.rows[0].vendor_net_kobo));
    vendorSubaccountCode = lockedOrder.rows[0].paystack_subaccount_code;
    await checkout.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, $2, $3, $4, 'INITIALIZED')`,
      [parsed.data.orderId, provider.data, reference, amountKobo],
    );
    await checkout.query("UPDATE orders SET payment_status = 'PENDING', updated_at = NOW() WHERE id = $1", [parsed.data.orderId]);
    await checkout.query('COMMIT');
  } catch (error) {
    await checkout.query('ROLLBACK');
    throw error;
  } finally {
    checkout.release();
  }
  const isPaystack = provider.data === 'PAYSTACK';
  const endpoint = isPaystack ? 'https://api.paystack.co/transaction/initialize' : 'https://api.flutterwave.com/v3/payments';
  const payload = isPaystack
    ? {
        email: customerEmail,
        amount: amountKobo,
        reference,
        currency: 'NGN',
        callback_url: `${config.paymentRedirectOrigin}/?order_id=${parsed.data.orderId}`,
        metadata: {
          orderId: parsed.data.orderId,
          source: 'Laundry-Map',
          vendorNetKobo,
          totalKobo: amountKobo,
        },
        ...(vendorSubaccountCode ? {
          subaccount: vendorSubaccountCode,
          split: {
            type: 'flat',
            currency: 'NGN',
            subaccounts: [{ subaccount: vendorSubaccountCode, share: vendorNetKobo }],
          },
        } : {}),
      }
    : { tx_ref: reference, amount: formatKoboAsNaira(BigInt(amountKobo)), currency: 'NGN', redirect_url: `${config.paymentRedirectOrigin}/?order_id=${parsed.data.orderId}`, customer: { email: customerEmail }, customizations: { title: 'Laundry Map', description: `Laundry order ${parsed.data.orderId}` } };
  let response: globalThis.Response;
  let result: { status?: boolean | string; data?: { authorization_url?: string; access_code?: string; link?: string } };
  try {
    response = await fetch(endpoint, {
      method: 'POST',
      headers: { Authorization: `Bearer ${providerSecret}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(10_000),
    });
    result = await response.json() as typeof result;
  } catch (error) {
    await pool.query("UPDATE payments SET status = 'FAILED', updated_at = NOW() WHERE provider = $1 AND provider_reference = $2", [provider.data, reference]);
    console.error(JSON.stringify({ event: 'payment_checkout_initialization_failed', provider: provider.data, reference, err: serializeError(error) }));
    return res.status(502).json({ error: 'Unable to initialize payment' });
  }
  const authorizationUrl = isPaystack ? result.data?.authorization_url : result.data?.link;
  const providerAccepted = isPaystack ? result.status === true : result.status === 'success';
  if (!response.ok || !providerAccepted || !authorizationUrl) {
    await pool.query("UPDATE payments SET status = 'FAILED', updated_at = NOW() WHERE provider = $1 AND provider_reference = $2", [provider.data, reference]);
    console.error(JSON.stringify({ event: 'payment_checkout_rejected', provider: provider.data, reference, httpStatus: response.status }));
    return res.status(502).json({ error: 'Unable to initialize payment' });
  }
  return res.json({
    authorization_url: authorizationUrl,
    authorizationUrl,
    access_code: isPaystack ? result.data?.access_code : undefined,
    reference,
    provider: provider.data,
  });
}));

app.get(['/api/payments/verify/:reference', '/api/transaction/verify/:reference'], authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  const reference = String(req.params.reference);
  if (!/^lm_[A-Za-z0-9_-]{1,200}$/.test(reference)) return res.status(400).json({ error: 'Invalid payment reference' });
  const payment = await pool.query<{ order_id: string; provider: 'PAYSTACK' | 'FLUTTERWAVE' }>(
    `SELECT provider, order_id FROM payments
     WHERE provider_reference = $1 AND order_id IN
       (SELECT id FROM orders WHERE customer_id = $2)`,
    [reference, req.user.id],
  );
  if (!payment.rows[0]) return res.status(404).json({ error: 'Payment reference not found' });
  const provider = payment.rows[0].provider;
  const secret = provider === 'PAYSTACK' ? process.env.PAYSTACK_SECRET_KEY : process.env.FLUTTERWAVE_SECRET_KEY;
  if (!secret) return res.status(503).json({ error: `${provider === 'PAYSTACK' ? 'Paystack' : 'Flutterwave'} is not configured` });
  let response: globalThis.Response;
  let verification: { status?: boolean | string; data?: { status?: string; amount?: number | string; currency?: string; reference?: string; tx_ref?: string; id?: number | string } };
  try {
    if (provider === 'PAYSTACK') {
      response = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10_000),
      });
    } else {
      const transactionId = typeof req.query.transaction_id === 'string' ? req.query.transaction_id : '';
      if (!/^\d+$/.test(transactionId)) return res.status(400).json({ error: 'Flutterwave transaction_id is required for server verification' });
      response = await fetch(`https://api.flutterwave.com/v3/transactions/${encodeURIComponent(transactionId)}/verify`, {
        headers: { Authorization: `Bearer ${secret}` },
        signal: AbortSignal.timeout(10_000),
      });
    }
    verification = await response.json() as typeof verification;
  } catch {
    return res.status(502).json({ error: 'Unable to verify payment' });
  }
  const data = verification.data;
  const verified = provider === 'PAYSTACK'
    ? verification.status === true && data?.status === 'success' && data.reference === reference
    : verification.status === 'success' && data?.status === 'successful' && data.tx_ref === reference;
  if (!response.ok || !verified || !data) {
    return res.status(409).json({ status: 'failed', reference });
  }
  const providerId = `verification-${provider.toLowerCase()}-${String(data.id ?? reference)}`;
  const rawBody = Buffer.from(JSON.stringify(provider === 'PAYSTACK'
    ? { event: 'charge.success', data: { id: providerId, reference, amount: data.amount, currency: data.currency, status: data.status } }
    : { type: 'charge.completed', data: { id: providerId, tx_ref: reference, amount: data.amount, currency: data.currency, status: data.status } }));
  const event = parsePaymentEvent(provider, rawBody);
  if (!event) return res.status(400).json({ error: `Invalid ${provider} verification response` });
  const processed = await processPaymentEvent(provider, event, rawBody);
  if (processed.result === 'confirmed' && processed.orderId && processed.customerId && processed.vendorUserId) {
    const order = await getOrderForActor(processed.orderId, processed.customerId, 'CUSTOMER');
    io.to(`user:${processed.customerId}`).emit('order:status', { id: processed.orderId, paymentStatus: 'PAID' });
    io.to(`user:${processed.vendorUserId}`).emit('order:created', order);
  } else if (processed.result === 'reconciliation_required' && processed.orderId && processed.customerId) {
    io.to(`user:${processed.customerId}`).emit('order:status', {
      id: processed.orderId,
      paymentReconciliationRequired: true,
    });
  }
  return res.json({
    status: processed.result,
    reference,
    orderId: processed.orderId,
    amount: data.amount,
    currency: data.currency,
  });
}));

app.post('/api/orders', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  const schema = z.object({
    vendorId: z.string().uuid(),
    pickupAddress: z.string().min(5).max(500),
    pickupLatitude: z.number().min(-90).max(90),
    pickupLongitude: z.number().min(-180).max(180),
    deliveryAddress: z.string().min(5).max(500),
    deliveryLatitude: z.number().min(-90).max(90),
    deliveryLongitude: z.number().min(-180).max(180),
    items: z.array(z.object({ service: z.enum(['WASH_AND_FOLD', 'EXPRESS_6H', 'DRY_CLEANING', 'DUVET_BEDDING', 'IRONING', 'IRONING_ONLY']), quantity: z.number().int().min(1).max(100) })).min(1).max(20),
  });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid order', details: parsed.error.flatten() });
  try {
    const order = await createOrder({ ...parsed.data, customerId: req.user.id });
    io.to(`user:${req.user.id}`).emit('order:created', order);
    return res.status(201).json(order);
  } catch (error) {
    if (error instanceof Error && error.message === 'VENDOR_NOT_FOUND') return res.status(404).json({ error: 'Vendor not found' });
    if (error instanceof Error && error.message === 'VENDOR_CLOSED') return res.status(409).json({ error: 'This vendor is not accepting orders right now' });
    if (error instanceof Error && error.message === 'SERVICE_UNAVAILABLE') return res.status(409).json({ error: 'One or more selected services are no longer available' });
    if (error instanceof Error && error.message === 'INVALID_ORDER_TOTAL') return res.status(400).json({ error: 'Order total is invalid' });
    throw error;
  }
}));

app.get('/api/orders/:id', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  const order = await getOrderForActor(String(req.params.id), req.user!.id, req.user!.role);
  if (!order) return res.status(404).json({ error: 'Order not found' });
  return res.json(order);
}));

app.get('/api/orders', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  return res.json(await listCustomerOrders(req.user.id));
}));

app.patch('/api/orders/:id/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  const status = req.body?.status;
  if (typeof status !== 'string' || !isOrderStatus(status)) return res.status(400).json({ error: 'Invalid status' });
  try {
    const result = await transitionOrder(String(req.params.id), status, req.user!.id, req.user!.role);
    io.to(`order:${result.id}`).emit('order:status', { id: result.id, status: result.status });
    io.to(`user:${result.customerId}`).emit('order:status', { id: result.id, status: result.status });
    return res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'FORBIDDEN') return res.status(403).json({ error: 'Not permitted to update this order' });
    if (error instanceof Error && error.message === 'INVALID_STATUS_TRANSITION') return res.status(409).json({ error: 'Invalid order status transition' });
    if (error instanceof Error && error.message === 'REFUND_REQUIRED') return res.status(409).json({ error: 'Paid orders require an operations-managed refund before cancellation' });
    throw error;
  }
}));

app.get('/api/vendor/orders', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  res.json(await listVendorOrders(req.user.id));
}));

app.get('/api/vendor/catalog', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  const result = await pool.query<{ id: string; business_name: string; service: string | null; price_kobo: string | null; capacity_status: string; operating_hours: Record<string, unknown>; payout_status: string; paystack_subaccount_code: string | null }>(
    `SELECT v.id, v.business_name, v.capacity_status, v.operating_hours, v.payout_status,
       v.paystack_subaccount_code, p.service, p.price_kobo
     FROM vendors v LEFT JOIN vendor_service_prices p ON p.vendor_id = v.id
     WHERE v.user_id = $1 ORDER BY p.service`,
    [req.user.id],
  );
  if (!result.rows.length) return res.status(404).json({ error: 'Vendor catalog not found' });
  res.json({
    id: result.rows[0].id,
    business_name: result.rows[0].business_name,
    capacityStatus: result.rows[0].capacity_status,
    operatingHours: result.rows[0].operating_hours,
    payoutStatus: result.rows[0].payout_status,
    subaccountConfigured: Boolean(result.rows[0].paystack_subaccount_code),
    services: result.rows.filter(({ service, price_kobo }) => service && price_kobo).map(({ service, price_kobo }) => ({ service, priceKobo: Number(price_kobo) })),
  });
}));

app.put('/api/vendor/catalog/:service', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  const service = z.enum(['WASH_AND_FOLD', 'EXPRESS_6H', 'DRY_CLEANING', 'DUVET_BEDDING', 'IRONING', 'IRONING_ONLY']).safeParse(req.params.service);
  const parsed = z.object({ priceNaira: z.number().positive().finite() }).safeParse(req.body);
  if (!service.success || !parsed.success) return res.status(400).json({ error: 'Invalid service price' });
  const priceKobo = nairaToKobo(parsed.data.priceNaira);
  if (priceKobo === null) return res.status(400).json({ error: 'Price must be a positive NGN amount with no more than two decimal places' });
  const result = await pool.query(
    `INSERT INTO vendor_service_prices (vendor_id, service, price_kobo)
     SELECT id, $2::laundry_service, $3 FROM vendors WHERE user_id = $1 AND approval_status = 'ACTIVE'
     ON CONFLICT (vendor_id, service) DO UPDATE SET price_kobo = EXCLUDED.price_kobo
     RETURNING service, price_kobo`,
    [req.user.id, service.data, priceKobo],
  );
  if (!result.rows[0]) return res.status(403).json({ error: 'Vendor account is not active' });
  res.json({ service: result.rows[0].service, priceKobo: Number(result.rows[0].price_kobo) });
}));

app.delete('/api/vendor/catalog/:service', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  const service = z.enum(['WASH_AND_FOLD', 'EXPRESS_6H', 'DRY_CLEANING', 'DUVET_BEDDING', 'IRONING', 'IRONING_ONLY']).safeParse(req.params.service);
  if (!service.success) return res.status(400).json({ error: 'Invalid service' });
  const result = await pool.query(
    `DELETE FROM vendor_service_prices p USING vendors v
     WHERE p.vendor_id = v.id AND v.user_id = $1 AND p.service = $2::laundry_service
     RETURNING p.service`,
    [req.user.id, service.data],
  );
  if (!result.rowCount) return res.status(404).json({ error: 'Service not found' });
  res.json({ ok: true });
}));

app.post('/api/vendor/orders/:id/accept', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  try {
    const result = await acceptVendorOrder(String(req.params.id), req.user.id);
    io.to(`order:${result.id}`).emit('vendor:accepted', result);
    io.to('role:COURIER').emit('dispatch:available');
    return res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'FORBIDDEN') return res.status(403).json({ error: 'Not permitted to accept this order' });
    if (error instanceof Error && (error.message === 'ORDER_UNAVAILABLE' || error.message === 'ACCEPTANCE_EXPIRED')) return res.status(409).json({ error: 'The acceptance window has closed' });
    throw error;
  }
}));

app.get('/api/courier/jobs', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  res.json(await listCourierJobs(req.user.id));
}));

app.post('/api/couriers/location', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  const parsed = z.object({
    orderId: z.string().uuid(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid courier location' });
  const order = await getOrderForActor(parsed.data.orderId, req.user.id, 'COURIER');
  if (!order) return res.status(404).json({ error: 'Assigned order not found' });
  await pool.query(
    `INSERT INTO courier_locations (courier_id, order_id, location, recorded_at)
     VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, NOW())
     ON CONFLICT (courier_id, order_id) DO UPDATE
     SET location = EXCLUDED.location, recorded_at = NOW()`,
    [req.user.id, parsed.data.orderId, parsed.data.longitude, parsed.data.latitude],
  );
  io.to(`order:${parsed.data.orderId}`).emit('driver:location', parsed.data);
  res.json({ ok: true });
}));

app.post('/api/courier/location', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  const parsed = z.object({
    orderId: z.string().uuid().optional(),
    latitude: z.number().min(-90).max(90),
    longitude: z.number().min(-180).max(180),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid courier location' });
  if (parsed.data.orderId && !await getOrderForActor(parsed.data.orderId, req.user.id, 'COURIER')) {
    return res.status(404).json({ error: 'Assigned order not found' });
  }
  const result = await pool.query(
    `INSERT INTO courier_presence (user_id, latitude, longitude, recorded_at)
     SELECT $1, $2, $3, NOW()
     WHERE EXISTS (SELECT 1 FROM couriers WHERE user_id = $1 AND verification_status = 'VERIFIED')
     ON CONFLICT (user_id) DO UPDATE
       SET latitude = EXCLUDED.latitude, longitude = EXCLUDED.longitude, recorded_at = NOW()
     RETURNING user_id, latitude, longitude, recorded_at`,
    [req.user.id, parsed.data.latitude, parsed.data.longitude],
  );
  if (!result.rows[0]) return res.status(403).json({ error: 'Courier account is not verified' });
  if (parsed.data.orderId) {
    await pool.query(
      `INSERT INTO courier_locations (courier_id, order_id, location, recorded_at)
       VALUES ($1, $2, ST_SetSRID(ST_MakePoint($3, $4), 4326)::geography, NOW())
       ON CONFLICT (courier_id, order_id) DO UPDATE
         SET location = EXCLUDED.location, recorded_at = NOW()`,
      [req.user.id, parsed.data.orderId, parsed.data.longitude, parsed.data.latitude],
    );
    io.to(`order:${parsed.data.orderId}`).emit('driver:location', parsed.data);
  }
  io.to('role:ADMIN').emit('courier:presence', result.rows[0]);
  res.json({ ok: true, recordedAt: result.rows[0].recorded_at });
}));

app.post('/api/courier/jobs/:id/complete', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  const parsed = z.object({ otp: z.string().regex(/^\d{6}$/) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Enter the six-digit delivery code' });
  try {
    const result = await completeDelivery(String(req.params.id), req.user.id, parsed.data.otp);
    io.to(`order:${result.id}`).emit('order:status', { id: result.id, status: result.status });
    io.to(`user:${result.customerId}`).emit('order:status', { id: result.id, status: result.status });
    return res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'FORBIDDEN') return res.status(403).json({ error: 'This dispatch is assigned to another courier' });
    if (error instanceof Error && error.message === 'INVALID_OTP') return res.status(400).json({ error: 'The delivery code does not match' });
    if (error instanceof Error && error.message === 'ORDER_NOT_READY') return res.status(409).json({ error: 'This order is not ready for delivery confirmation' });
    throw error;
  }
}));

app.post('/api/courier/jobs/:id/accept', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  try {
    const result = await assignCourier(String(req.params.id), req.user.id);
    io.to(`order:${result.id}`).emit('order:status', { id: result.id, status: result.status });
    io.to(`user:${result.customerId}`).emit('order:status', { id: result.id, status: result.status });
    return res.status(200).json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'JOB_UNAVAILABLE') return res.status(409).json({ error: 'Job is no longer available' });
    if (error instanceof Error && error.message === 'COURIER_NOT_FOUND') return res.status(403).json({ error: 'Courier account is inactive' });
    throw error;
  }
}));

app.get('/api/admin/overview', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const [orders, payments, vendors, couriers, refunds] = await Promise.all([
    pool.query(`SELECT status, COUNT(*)::integer AS count FROM orders GROUP BY status`),
    pool.query(`SELECT payment_status, COUNT(*)::integer AS count, COALESCE(SUM(subtotal_kobo), 0)::text AS kobo FROM orders GROUP BY payment_status`),
    pool.query(`SELECT approval_status, COUNT(*)::integer AS count FROM vendors GROUP BY approval_status`),
    pool.query(`SELECT availability_status, COUNT(*)::integer AS count FROM couriers GROUP BY availability_status`),
    pool.query(`SELECT COUNT(*)::integer AS count FROM payment_reconciliation_events WHERE reason = 'OPERATIONS_REFUND_CONFIRMED'`),
  ]);
  res.json({
    activeOrdersByStatus: orders.rows,
    paymentVolume: payments.rows,
    vendorsByStatus: vendors.rows,
    courierActivity: couriers.rows,
    confirmedRefunds: refunds.rows[0]?.count ?? 0,
  });
}));

app.get('/api/admin/metrics', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const [orders, payments, acceptance, couriers] = await Promise.all([
    pool.query(`SELECT status, COUNT(*)::integer AS count FROM orders GROUP BY status`),
    pool.query(`SELECT payment_status, COUNT(*)::integer AS count, COALESCE(SUM(subtotal_kobo), 0)::text AS kobo FROM orders GROUP BY payment_status`),
    pool.query(`SELECT COUNT(*) FILTER (WHERE vendor_accepted_at IS NOT NULL)::integer AS accepted,
                     COUNT(*) FILTER (WHERE status = 'CANCELLED' AND vendor_accepted_at IS NULL)::integer AS timed_out
              FROM orders WHERE payment_status = 'PAID'`),
    pool.query(`SELECT availability_status, COUNT(*)::integer AS count FROM couriers GROUP BY availability_status`),
  ]);
  res.json({ activeOrdersByStatus: orders.rows, paymentVolume: payments.rows, vendorAcceptance: acceptance.rows[0], courierActivity: couriers.rows });
}));

app.get('/api/admin/audit', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query(
    `SELECT id, actor_id, actor_role, action, target_type, target_id, details, ip_address, created_at
     FROM admin_audit_log ORDER BY created_at DESC LIMIT 500`,
  );
  res.json(result.rows);
}));

app.get('/api/admin/users', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const search = typeof req.query.search === 'string' ? `%${req.query.search.trim()}%` : null;
  const role = typeof req.query.role === 'string' && ['CUSTOMER', 'VENDOR', 'COURIER', 'ADMIN'].includes(req.query.role) ? req.query.role : null;
  const result = await pool.query(
    `SELECT id, full_name, email, phone, role, is_active, created_at
     FROM users
     WHERE ($1::text IS NULL OR role = $1) AND ($2::text IS NULL OR full_name ILIKE $2 OR email ILIKE $2 OR phone ILIKE $2)
     ORDER BY created_at DESC LIMIT 200`,
    [role, search],
  );
  res.json(result.rows);
}));

app.patch('/api/admin/users/:id/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({ isActive: z.boolean() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid account status' });
  const result = await pool.query(
    `UPDATE users SET is_active = $2, updated_at = NOW() WHERE id = $1
     RETURNING id, full_name, email, role, is_active`,
    [String(req.params.id), parsed.data.isActive],
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'User not found' });
  await recordAdminAudit(req.user!.id, parsed.data.isActive ? 'user.activate' : 'user.suspend', 'user', String(req.params.id), { isActive: parsed.data.isActive }, req);
  res.json(result.rows[0]);
}));

app.get('/api/admin/vendors', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query(
    `SELECT v.id, v.business_name, v.address, v.approval_status, v.capacity_status, v.operating_hours, v.service_radius_meters,
            v.payout_status, (v.paystack_subaccount_code IS NOT NULL) AS subaccount_configured,
            v.is_active, v.user_id, u.full_name, u.email,
            (SELECT COALESCE(json_agg(json_build_object('service', p.service, 'priceKobo', p.price_kobo) ORDER BY p.service), '[]'::json)
             FROM vendor_service_prices p WHERE p.vendor_id = v.id) AS services
     FROM vendors v JOIN users u ON u.id = v.user_id
     ORDER BY v.created_at DESC LIMIT 200`,
  );
  res.json(result.rows);
}));

app.patch('/api/admin/vendors/:id/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({
    approvalStatus: z.enum(['PENDING_APPROVAL', 'ACTIVE', 'SUSPENDED']),
    operatingHours: z.record(z.string(), z.unknown()).optional(),
    capacityStatus: z.enum(['OPEN', 'BUSY', 'CLOSED']).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid vendor status' });
  const result = await pool.query(
    `UPDATE vendors SET approval_status = $2,
       is_active = $2 = 'ACTIVE',
       operating_hours = COALESCE($3::JSONB, operating_hours),
       capacity_status = COALESCE($4, capacity_status),
       updated_at = NOW() WHERE id = $1
     RETURNING id, user_id, business_name, approval_status, operating_hours, is_active, capacity_status`,
    [String(req.params.id), parsed.data.approvalStatus, parsed.data.operatingHours ? JSON.stringify(parsed.data.operatingHours) : null, parsed.data.capacityStatus ?? null],
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'Vendor not found' });
  await recordAdminAudit(req.user!.id, 'vendor.status.change', 'vendor', String(req.params.id), parsed.data, req);
  res.json(result.rows[0]);
}));

app.get('/api/admin/couriers', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query(
    `SELECT c.id, c.user_id, c.verification_status, c.availability_status, c.vehicle_type, c.updated_at,
            u.full_name, u.email, u.is_active
     FROM couriers c JOIN users u ON u.id = c.user_id
     ORDER BY c.created_at DESC LIMIT 200`,
  );
  res.json(result.rows);
}));

app.patch('/api/admin/couriers/:id/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({
    verificationStatus: z.enum(['PENDING_APPROVAL', 'VERIFIED', 'SUSPENDED']).optional(),
    availabilityStatus: z.enum(['OFFLINE', 'AVAILABLE', 'ON_DELIVERY']).optional(),
  }).safeParse(req.body);
  if (!parsed.success || (!parsed.data.verificationStatus && !parsed.data.availabilityStatus)) {
    return res.status(400).json({ error: 'Invalid courier status' });
  }
  const result = await pool.query(
    `UPDATE couriers SET
       verification_status = COALESCE($2, verification_status),
       availability_status = COALESCE($3, availability_status),
       updated_at = NOW() WHERE id = $1
     RETURNING id, user_id, verification_status, availability_status`,
    [String(req.params.id), parsed.data.verificationStatus ?? null, parsed.data.availabilityStatus ?? null],
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'Courier not found' });
  await recordAdminAudit(req.user!.id, 'courier.status.change', 'courier', String(req.params.id), parsed.data, req);
  res.json(result.rows[0]);
}));

app.patch('/api/courier/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  const parsed = z.object({
    availabilityStatus: z.enum(['OFFLINE', 'AVAILABLE', 'ON_DELIVERY']).optional(),
    serviceZone: z.enum(['Karu', 'Mararaba', 'Nyanya', 'Lugbe', 'Utako', 'Garki', 'Wuse', 'Maitama', 'Kubwa', 'Gwarinpa', 'Nasarawa', 'Abuja']).optional(),
  }).refine((value) => value.availabilityStatus !== undefined || value.serviceZone !== undefined).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid courier controls' });
  const result = await pool.query(
    `UPDATE couriers SET
       availability_status = COALESCE($2, availability_status),
       service_zone = COALESCE($3, service_zone),
       updated_at = NOW()
     WHERE user_id = $1 AND verification_status = 'VERIFIED'
     RETURNING verification_status, availability_status, service_zone`,
    [req.user.id, parsed.data.availabilityStatus ?? null, parsed.data.serviceZone ?? null],
  );
  if (!result.rows[0]) {
    const courier = await pool.query('SELECT 1 FROM couriers WHERE user_id = $1', [req.user.id]);
    return res.status(courier.rows[0] ? 403 : 404).json({
      error: courier.rows[0] ? 'Courier account is not verified' : 'Courier account not found',
    });
  }
  res.json(result.rows[0]);
}));

app.get('/api/courier/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  const result = await pool.query<{ verification_status: string; availability_status: string; service_zone: string | null }>(
    'SELECT verification_status, availability_status, service_zone FROM couriers WHERE user_id = $1',
    [req.user.id],
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'Courier account not found' });
  res.json(result.rows[0]);
}));

app.post('/api/courier/subaccount', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  if (process.env.COURIER_DIRECT_SPLIT_ENABLED !== 'true') return res.status(409).json({ error: 'Direct courier split payouts are disabled' });
  const parsed = z.object({
    bankCode: z.string().regex(/^\d{3,6}$/),
    accountNumber: z.string().regex(/^\d{10}$/),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid courier payout details' });
  const secret = process.env.PAYSTACK_SECRET_KEY;
  if (!secret) return res.status(503).json({ error: 'Paystack is not configured' });
  const courier = await pool.query<{ id: string; verification_status: string; user_full_name: string }>(
    `SELECT c.id, c.verification_status, u.full_name AS user_full_name
     FROM couriers c JOIN users u ON u.id = c.user_id WHERE c.user_id = $1`,
    [req.user.id],
  );
  if (!courier.rows[0] || courier.rows[0].verification_status !== 'VERIFIED') return res.status(403).json({ error: 'Courier account is not verified' });
  const resolveResponse = await fetch(`https://api.paystack.co/bank/resolve?account_number=${encodeURIComponent(parsed.data.accountNumber)}&bank_code=${encodeURIComponent(parsed.data.bankCode)}`, {
    headers: { Authorization: `Bearer ${secret}` },
    signal: AbortSignal.timeout(10_000),
  });
  const resolved = await resolveResponse.json() as { status?: boolean; data?: { account_name?: string } };
  if (!resolveResponse.ok || resolved.status !== true || !resolved.data?.account_name) return res.status(422).json({ error: 'Could not verify the Nigerian bank account' });
  const createResponse = await fetch('https://api.paystack.co/subaccount', {
    method: 'POST',
    headers: { Authorization: `Bearer ${secret}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      business_name: courier.rows[0].user_full_name,
      settlement_bank: parsed.data.bankCode,
      account_number: parsed.data.accountNumber,
      percentage_charge: 0,
    }),
    signal: AbortSignal.timeout(10_000),
  });
  const created = await createResponse.json() as { status?: boolean; data?: { subaccount_code?: string } };
  if (!createResponse.ok || created.status !== true || !created.data?.subaccount_code) return res.status(502).json({ error: 'Unable to create Paystack courier subaccount' });
  await pool.query(
    `UPDATE couriers SET paystack_subaccount_code = $2, bank_code = $3,
       account_number = $4, account_name = $5, payout_status = 'VERIFIED', updated_at = NOW()
     WHERE id = $1`,
    [courier.rows[0].id, created.data.subaccount_code, parsed.data.bankCode, parsed.data.accountNumber, resolved.data.account_name],
  );
  res.status(201).json({
    paystackSubaccountCode: created.data.subaccount_code,
    bankCode: parsed.data.bankCode,
    accountNumberMasked: `******${parsed.data.accountNumber.slice(-4)}`,
    accountName: resolved.data.account_name,
    payoutStatus: 'VERIFIED',
  });
}));

app.patch('/api/vendor/status', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  const parsed = z.object({
    operatingHours: z.record(z.string(), z.unknown()).optional(),
    serviceRadiusMeters: z.number().int().min(1000).max(100000).optional(),
    capacityStatus: z.enum(['OPEN', 'BUSY', 'CLOSED']).optional(),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid vendor controls' });
  const result = await pool.query(
    `UPDATE vendors SET
       operating_hours = COALESCE($2::JSONB, operating_hours),
       service_radius_meters = COALESCE($3, service_radius_meters),
       capacity_status = COALESCE($4, capacity_status),
       updated_at = NOW()
     WHERE user_id = $1 AND approval_status = 'ACTIVE'
     RETURNING approval_status, operating_hours, service_radius_meters, capacity_status`,
    [req.user.id, parsed.data.operatingHours ? JSON.stringify(parsed.data.operatingHours) : null, parsed.data.serviceRadiusMeters ?? null, parsed.data.capacityStatus ?? null],
  );
  if (!result.rows[0]) return res.status(403).json({ error: 'Vendor account is not active' });
  res.json(result.rows[0]);
}));

app.get('/api/vendor/balance', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'VENDOR') return res.status(403).json({ error: 'Vendor account required' });
  const vendor = await pool.query<{ id: string }>('SELECT id FROM vendors WHERE user_id = $1', [req.user.id]);
  if (!vendor.rows[0]) return res.status(404).json({ error: 'Vendor account not found' });
  const [available, pending, paid, history] = await Promise.all([
    pool.query<{ kobo: string }>(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_kobo ELSE -amount_kobo END), 0)::text AS kobo
       FROM ledger_entries WHERE account_type = 'VENDOR' AND owner_id = $1`,
      [req.user.id],
    ),
    pool.query<{ kobo: string }>(
      `SELECT COALESCE(SUM(vendor_net_kobo), 0)::text AS kobo
       FROM orders o JOIN vendors v ON v.id = o.vendor_id
       WHERE v.user_id = $1 AND o.payment_status = 'PAID' AND o.status != 'DELIVERED' AND o.status != 'CANCELLED'`,
      [req.user.id],
    ),
    pool.query<{ kobo: string }>(
      `SELECT COALESCE(SUM(amount_kobo), 0)::text AS kobo
       FROM ledger_entries WHERE account_type = 'VENDOR' AND owner_id = $1 AND entry_type = 'PAYOUT' AND direction = 'DEBIT'`,
      [req.user.id],
    ),
    pool.query(
      `SELECT id, order_id, account_type, owner_id, direction, amount_kobo, currency, reference, entry_type, created_at
       FROM ledger_entries WHERE (account_type = 'VENDOR' AND owner_id = $1)
          OR (account_type = 'ESCROW_HOLD' AND owner_id = $1)
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [req.user.id],
    ),
  ]);
  res.json({
    availableBalanceKobo: available.rows[0].kobo,
    pendingEscrowKobo: pending.rows[0].kobo,
    totalPaidOutKobo: paid.rows[0].kobo,
    ledger: history.rows,
  });
}));

app.get('/api/courier/balance', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'COURIER') return res.status(403).json({ error: 'Courier account required' });
  const [available, pending, paid, history] = await Promise.all([
    pool.query<{ kobo: string }>(
      `SELECT COALESCE(SUM(CASE WHEN direction = 'CREDIT' THEN amount_kobo ELSE -amount_kobo END), 0)::text AS kobo
       FROM ledger_entries WHERE account_type = 'COURIER' AND owner_id = $1`,
      [req.user.id],
    ),
    pool.query<{ kobo: string }>(
      `SELECT COALESCE(SUM(courier_fee_kobo), 0)::text AS kobo
       FROM orders WHERE courier_id = $1 AND payment_status = 'PAID' AND status != 'DELIVERED' AND status != 'CANCELLED'`,
      [req.user.id],
    ),
    pool.query<{ kobo: string }>(
      `SELECT COALESCE(SUM(amount_kobo), 0)::text AS kobo
       FROM ledger_entries WHERE account_type = 'COURIER' AND owner_id = $1 AND entry_type = 'PAYOUT' AND direction = 'DEBIT'`,
      [req.user.id],
    ),
    pool.query(
      `SELECT id, order_id, account_type, owner_id, direction, amount_kobo, currency, reference, entry_type, created_at
       FROM ledger_entries WHERE account_type = 'COURIER' AND owner_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 100`,
      [req.user.id],
    ),
  ]);
  res.json({
    availableBalanceKobo: available.rows[0].kobo,
    pendingEscrowKobo: pending.rows[0].kobo,
    totalPaidOutKobo: paid.rows[0].kobo,
    ledger: history.rows,
  });
}));

app.get('/api/admin/ledger', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const limit = Math.min(500, Math.max(1, Number(req.query.limit ?? 100)));
  const offset = Math.max(0, Number(req.query.offset ?? 0));
  if (!Number.isSafeInteger(limit) || !Number.isSafeInteger(offset)) return res.status(400).json({ error: 'Invalid pagination' });
  const [entries, count] = await Promise.all([
    pool.query(
      `SELECT id, order_id, account_type, owner_id, direction, amount_kobo, currency, reference, entry_type, created_at
       FROM ledger_entries ORDER BY created_at DESC, id DESC LIMIT $1 OFFSET $2`,
      [limit, offset],
    ),
    pool.query<{ count: string }>('SELECT COUNT(*)::text AS count FROM ledger_entries'),
  ]);
  res.json({ entries: entries.rows, pagination: { limit, offset, total: Number(count.rows[0].count) } });
}));

app.post('/api/admin/payouts/:recipientType/:recipientId/confirm', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const recipientType = String(req.params.recipientType).toUpperCase();
  if (!['VENDOR', 'COURIER'].includes(recipientType)) return res.status(400).json({ error: 'Invalid payout recipient type' });
  const parsed = z.object({
    amountKobo: z.number().int().positive().max(Number.MAX_SAFE_INTEGER),
    providerPayoutReference: z.string().trim().min(1).max(200),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid payout details' });
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const payout = await client.query(
      `INSERT INTO marketplace_payouts
        (recipient_type, recipient_id, amount_kobo, provider_payout_reference, confirmed_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (provider_payout_reference) DO NOTHING
       RETURNING id, recipient_type, recipient_id, amount_kobo, provider_payout_reference`,
      [recipientType, String(req.params.recipientId), parsed.data.amountKobo.toString(), parsed.data.providerPayoutReference, req.user!.id],
    );
    if (payout.rowCount) {
      await insertBalancedLedgerPair(
        client,
        null,
        parsed.data.providerPayoutReference,
        'PAYOUT',
        { accountType: 'PLATFORM', ownerId: null },
        {
          accountType: recipientType === 'VENDOR' ? 'VENDOR' : 'COURIER',
          ownerId: String(req.params.recipientId),
        },
        BigInt(parsed.data.amountKobo),
      );
    }
    await client.query('COMMIT');
    if (!payout.rows[0]) return res.status(409).json({ error: 'Payout reference already exists' });
    await recordAdminAudit(req.user!.id, 'payout.confirm', 'payout', payout.rows[0].id, parsed.data, req);
    res.status(201).json(payout.rows[0]);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}));

app.get('/api/admin/orders', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query(
    `SELECT o.id, o.status, o.payment_status, o.payment_reconciliation_required, o.subtotal_kobo, o.courier_id, o.vendor_accepted_at,
            o.currency, o.created_at, o.cancelled_at,
            u.full_name AS customer_name,
            v.business_name AS vendor_name,
            COALESCE(json_agg(json_build_object('status', h.status, 'at', h.created_at) ORDER BY h.created_at)
              FILTER (WHERE h.id IS NOT NULL), '[]') AS history
     FROM orders o JOIN users u ON u.id = o.customer_id JOIN vendors v ON v.id = o.vendor_id
     LEFT JOIN order_status_history h ON h.order_id = o.id
     GROUP BY o.id, u.full_name, v.business_name
     ORDER BY o.created_at DESC LIMIT 200`,
  );
  res.json(result.rows);
}));

app.post('/api/admin/orders/:id/assign', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({ courierId: z.string().uuid() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A valid courierId is required' });
  const courier = await pool.query(
    `SELECT c.user_id FROM couriers c JOIN users u ON u.id = c.user_id
     WHERE c.user_id = $1 AND c.verification_status = 'VERIFIED' AND u.is_active = TRUE`,
    [parsed.data.courierId],
  );
  if (!courier.rows[0]) return res.status(403).json({ error: 'Courier account is not verified and active' });
  try {
    const assigned = await assignCourier(String(req.params.id), parsed.data.courierId);
    await recordAdminAudit(req.user!.id, 'order.courier.assign', 'order', assigned.id, { courierId: assigned.courierId }, req);
    io.to(`order:${assigned.id}`).emit('order:status', { id: assigned.id, status: assigned.status });
    io.to(`user:${assigned.customerId}`).emit('order:status', { id: assigned.id, status: assigned.status });
    io.to(`user:${assigned.courierId}`).emit('dispatch:assigned', { id: assigned.id, status: assigned.status });
    return res.json(assigned);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'JOB_UNAVAILABLE') return res.status(409).json({ error: 'Order is not ready for courier assignment' });
    if (error instanceof Error && error.message === 'COURIER_NOT_FOUND') return res.status(404).json({ error: 'Active courier account not found' });
    throw error;
  }
}));

app.get('/api/admin/refunds', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query(
    `SELECT o.id AS order_id, o.status, o.payment_status, o.payment_reconciliation_required,
            p.provider, p.provider_reference, p.amount_kobo,
            r.reason, r.details, r.created_at
     FROM orders o LEFT JOIN payments p ON p.order_id = o.id
     LEFT JOIN payment_reconciliation_events r ON r.order_id = o.id
     WHERE o.payment_reconciliation_required = TRUE OR o.payment_status = 'REFUNDED'
     ORDER BY o.updated_at DESC LIMIT 200`,
  );
  res.json(result.rows);
}));

app.get('/api/admin/payments', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const [webhooks, reconciliations] = await Promise.all([
    pool.query(
      `SELECT provider, event_id, event_type, processing_result, payload_sha256, received_at, processed_at
       FROM payment_webhook_events ORDER BY received_at DESC LIMIT 200`,
    ),
    pool.query(
      `SELECT id, order_id, payment_id, provider, provider_reference, reason, details, created_at
       FROM payment_reconciliation_events ORDER BY created_at DESC LIMIT 200`,
    ),
  ]);
  res.json({ webhooks: webhooks.rows, reconciliations: reconciliations.rows });
}));

app.post('/api/orders/:id/disputes', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'CUSTOMER') return res.status(403).json({ error: 'Customer account required' });
  const parsed = z.object({ reason: z.string().trim().min(3).max(1000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a dispute reason' });
  const order = await pool.query<{ id: string }>(
    'SELECT id FROM orders WHERE id = $1 AND customer_id = $2',
    [String(req.params.id), req.user.id],
  );
  if (!order.rows[0]) return res.status(404).json({ error: 'Order not found' });
  const created = await pool.query(
    `INSERT INTO order_disputes (order_id, customer_id, reason)
     VALUES ($1, $2, $3) RETURNING id, order_id, reason, status, created_at`,
    [order.rows[0].id, req.user.id, parsed.data.reason],
  );
  io.to('role:ADMIN').emit('dispute:created', created.rows[0]);
  res.status(201).json(created.rows[0]);
}));

app.get('/api/admin/disputes', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query(
    `SELECT d.id, d.order_id, d.customer_id, d.reason, d.status, d.resolution, d.created_at, d.resolved_at,
            u.full_name AS customer_name, o.status AS order_status, v.business_name AS vendor_name
     FROM order_disputes d JOIN users u ON u.id = d.customer_id
     JOIN orders o ON o.id = d.order_id JOIN vendors v ON v.id = o.vendor_id
     ORDER BY d.created_at DESC LIMIT 200`,
  );
  res.json(result.rows);
}));

app.patch('/api/admin/disputes/:id', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({ resolution: z.string().trim().min(3).max(1000) }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide a resolution' });
  const result = await pool.query(
    `UPDATE order_disputes SET status = 'RESOLVED', resolution = $2, resolved_by = $3, resolved_at = NOW()
     WHERE id = $1 AND status = 'OPEN'
     RETURNING id, order_id, status, resolution, resolved_at`,
    [String(req.params.id), parsed.data.resolution, req.user!.id],
  );
  if (!result.rows[0]) return res.status(404).json({ error: 'Open dispute not found' });
  await recordAdminAudit(req.user!.id, 'order.dispute.resolve', 'dispute', String(req.params.id), parsed.data, req);
  res.json(result.rows[0]);
}));

app.get('/api/admin/settings', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const result = await pool.query('SELECT key, value, updated_at FROM platform_settings ORDER BY key');
  res.json(result.rows);
}));

app.put('/api/admin/settings/:key', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  if (typeof req.body?.value !== 'object' || req.body.value === null) return res.status(400).json({ error: 'Setting value must be an object' });
  const key = String(req.params.key).slice(0, 100);
  const result = await pool.query(
    `INSERT INTO platform_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2::JSONB, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
     RETURNING key, value, updated_at`,
    [key, JSON.stringify(req.body.value), req.user!.id],
  );
  await recordAdminAudit(req.user!.id, 'platform_setting.update', 'setting', key, { value: req.body.value }, req);
  res.json(result.rows[0]);
}));

app.put('/api/admin/settings', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({
    key: z.string().trim().min(1).max(100),
    value: z.record(z.string(), z.unknown()),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'A setting key and JSON object value are required' });
  const result = await pool.query(
    `INSERT INTO platform_settings (key, value, updated_by, updated_at)
     VALUES ($1, $2::JSONB, $3, NOW())
     ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_by = EXCLUDED.updated_by, updated_at = NOW()
     RETURNING key, value, updated_at`,
    [parsed.data.key, JSON.stringify(parsed.data.value), req.user!.id],
  );
  await recordAdminAudit(req.user!.id, 'platform_setting.update', 'setting', parsed.data.key, { value: parsed.data.value }, req);
  res.json(result.rows[0]);
}));

app.put('/api/admin/pricing/:vendorId/:service', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({ priceNaira: z.number().positive().finite() }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid price' });
  const priceText = parsed.data.priceNaira.toFixed(2);
  const whole = BigInt(priceText.split('.')[0]) * 100n;
  const fraction = BigInt(priceText.split('.')[1] ?? '00');
  const priceKobo = whole + fraction;
  if (priceKobo > BigInt(Number.MAX_SAFE_INTEGER)) return res.status(400).json({ error: 'Price is too large' });
  const service = String(req.params.service);
  if (!['WASH_AND_FOLD', 'EXPRESS_6H', 'DRY_CLEANING', 'DUVET_BEDDING', 'IRONING', 'IRONING_ONLY'].includes(service)) return res.status(400).json({ error: 'Invalid service' });
  const result = await pool.query(
    `INSERT INTO vendor_service_prices (vendor_id, service, price_kobo)
     VALUES ($1, $2::laundry_service, $3)
     ON CONFLICT (vendor_id, service) DO UPDATE SET price_kobo = EXCLUDED.price_kobo
     RETURNING vendor_id, service, price_kobo`,
    [String(req.params.vendorId), service, priceKobo.toString()],
  );
  await recordAdminAudit(req.user!.id, 'vendor.pricing.update', 'vendor', String(req.params.vendorId), { service, priceKobo: priceKobo.toString() }, req);
  res.json(result.rows[0]);
}));

app.post('/api/operations/orders/:id/refund', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (req.user?.role !== 'ADMIN') return res.status(403).json({ error: 'Operations account required' });
  const parsed = z.object({
    refundReference: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(3).max(500),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide the completed provider refund reference and reason' });
  try {
    const result = await confirmOperationsRefund(
      String(req.params.id),
      req.user.id,
      parsed.data.refundReference,
      parsed.data.reason,
    );
    const event = {
      id: result.id,
      status: result.status,
      paymentStatus: result.paymentStatus,
      paymentReconciliationRequired: result.paymentReconciliationRequired,
    };
    await recordAdminAudit(req.user.id, 'order.refund.confirm', 'order', String(req.params.id), {
      refundReference: parsed.data.refundReference,
      reason: parsed.data.reason,
    }, req);
    io.to(`order:${result.id}`).emit('order:status', event);
    io.to(`user:${result.customerId}`).emit('order:status', event);
    io.to(`user:${result.vendorUserId}`).emit('order:status', event);
    return res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'REFUND_NOT_REQUIRED') return res.status(409).json({ error: 'Order is not awaiting a refund' });
    if (error instanceof Error && error.message === 'SUCCESSFUL_PAYMENT_NOT_FOUND') return res.status(409).json({ error: 'Successful payment record not found' });
    throw error;
  }
}));

app.post('/api/admin/refunds/:id/confirm', authenticate, asyncHandler(async (req: AuthenticatedRequest, res) => {
  if (!(await requireAdmin(req, res))) return;
  const parsed = z.object({
    refundReference: z.string().trim().min(1).max(200),
    reason: z.string().trim().min(3).max(500),
  }).safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Provide the completed provider refund reference and reason' });
  try {
    const result = await confirmOperationsRefund(String(req.params.id), req.user!.id, parsed.data.refundReference, parsed.data.reason);
    await recordAdminAudit(req.user!.id, 'order.refund.confirm', 'order', String(req.params.id), parsed.data, req);
    io.to(`order:${result.id}`).emit('order:status', { id: result.id, status: result.status, paymentStatus: result.paymentStatus, paymentReconciliationRequired: false });
    io.to(`user:${result.customerId}`).emit('order:status', { id: result.id, status: result.status, paymentStatus: result.paymentStatus });
    res.json(result);
  } catch (error) {
    if (error instanceof Error && error.message === 'ORDER_NOT_FOUND') return res.status(404).json({ error: 'Order not found' });
    if (error instanceof Error && error.message === 'REFUND_NOT_REQUIRED') return res.status(409).json({ error: 'Order is not awaiting a refund' });
    if (error instanceof Error && error.message === 'SUCCESSFUL_PAYMENT_NOT_FOUND') return res.status(409).json({ error: 'Successful payment record not found' });
    throw error;
  }
}));

app.use((error: unknown, _req: Request, res: Response, _next: NextFunction) => {
  if (typeof error === 'object' && error !== null && 'type' in error) {
    if (error.type === 'entity.parse.failed') return res.status(400).json({ error: 'Invalid JSON request body' });
    if (error.type === 'entity.too.large') return res.status(413).json({ error: 'Request body too large' });
  }
  console.error(JSON.stringify({ event: 'http_request_failed', err: serializeError(error) }));
  if (res.headersSent) return;
  const databaseFailure = publicDatabaseFailure(error);
  if (databaseFailure) return res.status(databaseFailure.status).json({ error: databaseFailure.error });
  res.status(500).json({ error: 'Internal server error' });
});

const vendorAcceptanceSweep = !isTestEnvironment ? setInterval(() => {
  void expireUnacceptedPaidOrders().then((expired) => {
    for (const order of expired) {
      const event = { id: order.id, status: 'CANCELLED', paymentReconciliationRequired: true };
      io.to(`order:${order.id}`).emit('order:status', event);
      io.to(`user:${order.customerId}`).emit('order:status', event);
      io.to(`user:${order.vendorUserId}`).emit('order:status', event);
    }
  }).catch((error: unknown) => {
    console.error(JSON.stringify({ event: 'vendor_acceptance_timeout_sweep_failed', err: serializeError(error) }));
  });
}, 5_000) : undefined;
vendorAcceptanceSweep?.unref();

if (!isTestEnvironment) {
  const port = Number(process.env.PORT ?? 4000);
  httpServer.listen(port, '0.0.0.0', () => console.log(`Laundry Map API listening on ${port}`));
}

async function shutdown() {
  if (vendorAcceptanceSweep) clearInterval(vendorAcceptanceSweep);
  httpServer.close();
  await closeServerDependencies();
  process.exit(0);
}

export async function closeServerDependencies() {
  await Promise.all([pool.end(), redis.quit(), redisSub.quit()]);
}

if (!isTestEnvironment) {
  process.on('SIGTERM', () => void shutdown());
  process.on('SIGINT', () => void shutdown());
}

export { app, httpServer, io };
