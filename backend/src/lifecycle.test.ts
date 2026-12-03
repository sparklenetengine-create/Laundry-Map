import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type Server as HttpServer } from 'node:http';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { Redis } from 'ioredis';
import { io as createClient, type Socket } from 'socket.io-client';
import { after, before, test } from 'node:test';
import { withTestDatabaseCleanup } from './test-database-cleanup.js';

const enabled = process.env.RUN_INTEGRATION_TESTS === 'true';

if (!enabled) {
  test('multi-role lifecycle suite (set RUN_INTEGRATION_TESTS=true)', { skip: true }, () => {});
} else {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET ??= 'laundry-map-lifecycle-jwt-secret-over-32-bytes';
  process.env.OTP_ENCRYPTION_KEY ??= 'laundry-map-lifecycle-otp-key-over-32-bytes';
  process.env.DATABASE_URL ??= 'postgres://laundry:laundry@127.0.0.1:5432/laundry_map';
  process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
  process.env.WEB_ORIGIN ??= 'http://localhost:3000';
  process.env.NEXT_PUBLIC_API_URL ??= 'http://localhost:4000';
  process.env.PAYSTACK_SECRET_KEY ??= 'lifecycle-paystack-secret';
  process.env.PAYSTACK_WEBHOOK_SECRET ??= process.env.PAYSTACK_SECRET_KEY;
  process.env.COURIER_FEE_KOBO ??= '150000';

  let pool!: import('pg').Pool;
  let httpServer: HttpServer;
  let apiUrl = '';
  let redis: Redis;
  let originalFetch: typeof globalThis.fetch = globalThis.fetch.bind(globalThis);
  let infrastructureAvailable = false;
  let closeServerDependencies: (() => Promise<void>) | undefined;
  const prefix = `lifecycle-${randomUUID()}`;
  const userIds: string[] = [];
  const orderIds: string[] = [];
  let adminToken = '';
  let customerToken = '';
  let vendorToken = '';
  let courierToken = '';
  let customerId = '';
  let vendorUserId = '';
  let courierUserId = '';
  let vendorId = '';
  let courierId = '';
  let socket: Socket | undefined;

  async function api<T>(path: string, token?: string, init?: RequestInit) {
    const response = await originalFetch(`${apiUrl}${path}`, {
      ...init,
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...init?.headers,
      },
    });
    const payload = await response.json().catch(() => ({}));
    return { status: response.status, payload: payload as T };
  }

  async function createAdmin() {
    const passwordHash = await bcrypt.hash('Lifecycle-Admin-Password-123', 12);
    const row = await pool.query<{ id: string }>(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, $4, 'ADMIN') RETURNING id`,
      ['Lifecycle Admin', `${prefix}-admin@example.test`, `+234${String(Date.now()).slice(-10)}01`, passwordHash],
    );
    userIds.push(row.rows[0].id);
    const login = await api<{ token: string }>(
      '/api/auth/login',
      undefined,
      { method: 'POST', body: JSON.stringify({ email: `${prefix}-admin@example.test`, password: 'Lifecycle-Admin-Password-123' }) },
    );
    assert.equal(login.status, 200);
    adminToken = login.payload.token;
  }

  before(async () => {
    try {
      const pg = (await import('pg')).default;
      const probe = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        connectionTimeoutMillis: 1500,
      });
      await probe.query('SELECT 1');
      await probe.end();
      redis = new Redis(process.env.REDIS_URL!, { lazyConnect: false, maxRetriesPerRequest: 1 });
      await redis.ping();
    } catch (error) {
      console.info(JSON.stringify({ event: 'lifecycle_suite_skipped', reason: error instanceof Error ? error.message : 'infrastructure_unavailable' }));
      infrastructureAvailable = false;
      return;
    }

    const db = await import('./db.js');
    infrastructureAvailable = true;
    pool = db.pool;
    const migrations = await pool.query<{ name: string }>('SELECT name FROM laundry_map_schema_migrations ORDER BY name');
    assert.ok(migrations.rows.some(({ name }) => name === '005_marketplace_splits_ledger.sql'));

    originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith('https://api.paystack.co/transaction/initialize')) {
        return new Response(JSON.stringify({
          status: true,
          data: { authorization_url: 'https://checkout.paystack.test/lifecycle', access_code: 'lifecycle-access', reference: JSON.parse(String(init?.body)).reference },
        }), { status: 200, headers: { 'Content-Type': 'application/json' } });
      }
      if (url.startsWith('https://api.paystack.co/transaction/verify/')) {
        return new Response(JSON.stringify({ status: true, data: { status: 'success', amount: 400000, currency: 'NGN' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return originalFetch(input, init);
    }) as typeof globalThis.fetch;

    const serverModule = await import('./server.js');
    closeServerDependencies = serverModule.closeServerDependencies;
    httpServer = serverModule.httpServer;
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    assert.ok(address && typeof address !== 'string');
    apiUrl = `http://127.0.0.1:${address.port}`;

    await createAdmin();
  });

  after(async () => {
    socket?.close();
    if (httpServer?.listening) {
      await new Promise<void>((resolve, reject) => httpServer.close((error) => error ? reject(error) : resolve()));
    }
    try {
      if (pool) {
        await withTestDatabaseCleanup(pool, async (client) => {
          await client.query('DELETE FROM admin_audit_log WHERE actor_id = ANY($1::uuid[])', [userIds]);
          await client.query('DELETE FROM ledger_entries WHERE order_id = ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM payment_reconciliation_events WHERE order_id = ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM payment_webhook_events WHERE event_id LIKE $1', [`${prefix}%`]);
          await client.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
          await client.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
          if (vendorId) await client.query('DELETE FROM vendors WHERE id = $1', [vendorId]);
          if (courierId) await client.query('DELETE FROM couriers WHERE id = $1', [courierId]);
          await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
        });
      }
    } finally {
      await Promise.all([closeServerDependencies?.(), redis?.quit()]);
      globalThis.fetch = originalFetch;
    }
  });

  test('multi-role lifecycle happy path settles, accepts, delivers, and credits ledger', async (context) => {
    if (!infrastructureAvailable) {
      context.skip('PostgreSQL/PostGIS or Redis unavailable');
      return;
    }
    const customerRegister = await api<{ token: string; user: { id: string } }>(
      '/api/auth/register',
      undefined,
      { method: 'POST', body: JSON.stringify({
        fullName: 'Lifecycle Customer', email: `${prefix}-customer@example.test`,
        phone: `+234${String(Date.now()).slice(-8)}20`, password: 'Lifecycle-Customer-Password-123',
      }) },
    );
    assert.equal(customerRegister.status, 201);
    customerId = customerRegister.payload.user.id;
    userIds.push(customerId);
    customerToken = customerRegister.payload.token;

    const vendorRegister = await api<{ user: { id: string } }>(
      '/api/auth/register',
      undefined,
      { method: 'POST', body: JSON.stringify({
        fullName: 'Lifecycle Vendor', email: `${prefix}-vendor@example.test`,
        phone: `+234${String(Date.now()).slice(-8)}21`, password: 'Lifecycle-Vendor-Password-123',
        role: 'VENDOR',
        businessName: 'Karu Lifecycle Laundry', businessAddress: 'Karu Central',
        latitude: 9.0095, longitude: 7.5624,
      }) },
    );
    assert.equal(vendorRegister.status, 202);
    vendorUserId = vendorRegister.payload.user.id;
    userIds.push(vendorUserId);
    const pendingVendorSession = await api<{ user: { role: string; approvalStatus: string } }>(
      '/api/auth/me',
      vendorRegister.payload.token,
    );
    assert.equal(pendingVendorSession.status, 200);
    assert.equal(pendingVendorSession.payload.user.role, 'VENDOR');
    assert.equal(pendingVendorSession.payload.user.approvalStatus, 'PENDING_APPROVAL');

    const courierRegister = await api<{ user: { id: string } }>(
      '/api/auth/register',
      undefined,
      { method: 'POST', body: JSON.stringify({
        fullName: 'Lifecycle Courier', email: `${prefix}-courier@example.test`,
        phone: `+234${String(Date.now()).slice(-8)}22`, password: 'Lifecycle-Courier-Password-123',
        role: 'COURIER', vehicleType: 'Motorcycle', serviceZone: 'Karu',
      }) },
    );
    assert.equal(courierRegister.status, 202);
    courierUserId = courierRegister.payload.user.id;
    userIds.push(courierUserId);

    const vendorRow = await pool.query<{ id: string }>('SELECT id FROM vendors WHERE user_id = $1', [vendorUserId]);
    vendorId = vendorRow.rows[0].id;
    await pool.query(
      `INSERT INTO vendor_service_prices (vendor_id, service, price_kobo)
       VALUES ($1, 'WASH_AND_FOLD', 250000), ($1, 'DRY_CLEANING', 500000), ($1, 'IRONING', 150000)`,
      [vendorId],
    );

    const courierRow = await pool.query<{ id: string }>('SELECT id FROM couriers WHERE user_id = $1', [courierUserId]);
    courierId = courierRow.rows[0].id;
    const courierDetails = await pool.query<{ vehicle_type: string; service_zone: string }>(
      'SELECT vehicle_type, service_zone FROM couriers WHERE id = $1',
      [courierId],
    );
    assert.deepEqual(courierDetails.rows[0], { vehicle_type: 'Motorcycle', service_zone: 'Karu' });

    assert.equal((await api(`/api/admin/vendors/${vendorId}/status`, adminToken, { method: 'PATCH', body: JSON.stringify({ approvalStatus: 'ACTIVE' }) })).status, 200);
    assert.equal((await api(`/api/admin/couriers/${courierId}/status`, adminToken, { method: 'PATCH', body: JSON.stringify({ verificationStatus: 'VERIFIED' }) })).status, 200);

    const vendorLogin = await api<{ token: string }>('/api/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: `${prefix}-vendor@example.test`, password: 'Lifecycle-Vendor-Password-123' }) });
    assert.equal(vendorLogin.status, 200);
    vendorToken = vendorLogin.payload.token;
    const courierLogin = await api<{ token: string }>('/api/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: `${prefix}-courier@example.test`, password: 'Lifecycle-Courier-Password-123' }) });
    assert.equal(courierLogin.status, 200);
    courierToken = courierLogin.payload.token;
    assert.equal((await api('/api/vendor/status', vendorToken, {
      method: 'PATCH',
      body: JSON.stringify({ operatingHours: { monday: '09:00-17:00' } }),
    })).status, 200);
    const vendorCatalog = await api<{ operatingHours: Record<string, unknown>; payoutStatus: string; subaccountConfigured: boolean }>(
      '/api/vendor/catalog',
      vendorToken,
    );
    assert.equal(vendorCatalog.status, 200);
    assert.deepEqual(vendorCatalog.payload.operatingHours, { monday: '09:00-17:00' });
    assert.equal(vendorCatalog.payload.payoutStatus, 'UNVERIFIED');
    assert.equal(vendorCatalog.payload.subaccountConfigured, false);

    assert.equal((await api('/api/courier/status', courierToken, {
      method: 'PATCH',
      body: JSON.stringify({ serviceZone: 'Mararaba' }),
    })).status, 200);
    const courierPresence = await api('/api/courier/location', courierToken, {
      method: 'POST',
      body: JSON.stringify({ latitude: 8.9939, longitude: 7.5736 }),
    });
    assert.equal(courierPresence.status, 200);

    const created = await api<{ id: string; subtotalKobo: number; deliveryFeeKobo: number }>('/api/orders', customerToken, {
      method: 'POST',
      body: JSON.stringify({
        vendorId,
        pickupAddress: 'Test pickup, Mararaba',
        pickupLatitude: 8.9912,
        pickupLongitude: 7.6031,
        deliveryAddress: 'Test delivery, Karu',
        deliveryLatitude: 9.0095,
        deliveryLongitude: 7.5624,
        items: [{ service: 'WASH_AND_FOLD', quantity: 1 }],
      }),
    });
    assert.equal(created.status, 201);
    const orderId = created.payload.id;
    orderIds.push(orderId);

    const checkout = await api<{ reference: string; authorizationUrl: string }>('/api/payments/initialize', customerToken, {
      method: 'POST',
      body: JSON.stringify({ orderId, provider: 'PAYSTACK' }),
    });
    assert.equal(checkout.status, 200);

    socket = createClient(apiUrl, { auth: { token: customerToken }, transports: ['websocket'], reconnection: false });
    await new Promise<void>((resolve, reject) => {
      socket?.once('connect', resolve);
      socket?.once('connect_error', reject);
    });
    await new Promise<{ ok: boolean }>((resolve, reject) => {
      socket?.timeout(5000).emit('order:subscribe', orderId, (error: Error | null, result?: { ok: boolean }) => error ? reject(error) : resolve(result ?? { ok: false }));
    });

    const webhookBody = Buffer.from(JSON.stringify({
      event: 'charge.success',
      data: { id: `${prefix}-charge-success`, reference: checkout.payload.reference, amount: created.payload.subtotalKobo + created.payload.deliveryFeeKobo, currency: 'NGN', fees: 2500 },
    }));
    const signature = createHmac('sha512', process.env.PAYSTACK_WEBHOOK_SECRET!).update(webhookBody).digest('hex');
    const unsigned = await originalFetch(`${apiUrl}/api/payments/paystack/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: webhookBody,
    });
    assert.equal(unsigned.status, 401);
    const tampered = await originalFetch(`${apiUrl}/api/payments/paystack/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': createHmac('sha512', 'wrong-secret').update(webhookBody).digest('hex') },
      body: webhookBody,
    });
    assert.equal(tampered.status, 401);
    const settled = await originalFetch(`${apiUrl}/api/payments/paystack/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': signature },
      body: webhookBody,
    });
    assert.equal(settled.status, 200);
    const replayed = await originalFetch(`${apiUrl}/api/payments/paystack/webhook`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-paystack-signature': signature },
      body: webhookBody,
    });
    assert.equal(replayed.status, 200);

    assert.equal((await api(`/api/vendor/orders/${orderId}/accept`, vendorToken, { method: 'POST' })).status, 200);
    assert.equal((await api(`/api/courier/jobs/${orderId}/accept`, courierToken, { method: 'POST' })).status, 200);
    assert.equal((await api(`/api/orders/${orderId}/status`, courierToken, { method: 'PATCH', body: JSON.stringify({ status: 'PICKED_UP' }) })).status, 200);
    assert.equal((await api(`/api/orders/${orderId}/status`, courierToken, { method: 'PATCH', body: JSON.stringify({ status: 'AT_LAUNDROMAT' }) })).status, 200);
    assert.equal((await api(`/api/orders/${orderId}/status`, vendorToken, { method: 'PATCH', body: JSON.stringify({ status: 'PROCESSING' }) })).status, 200);
    assert.equal((await api(`/api/orders/${orderId}/status`, vendorToken, { method: 'PATCH', body: JSON.stringify({ status: 'READY_FOR_DELIVERY' }) })).status, 200);
    assert.equal((await api(`/api/orders/${orderId}/status`, courierToken, { method: 'PATCH', body: JSON.stringify({ status: 'DRIVER_ASSIGNED_FOR_DROPOFF' }) })).status, 200);

    const customerOrders = await api<Array<{ id: string; deliveryOtp: string | null }>>('/api/orders', customerToken);
    const otp = customerOrders.payload.find((order) => order.id === orderId)?.deliveryOtp;
    assert.match(otp ?? '', /^\d{6}$/);
    const invalidOtp = otp === '000000' ? '000001' : '000000';
    assert.equal((await api(`/api/courier/jobs/${orderId}/complete`, courierToken, { method: 'POST', body: JSON.stringify({ otp: invalidOtp }) })).status, 400);
    assert.equal((await api(`/api/courier/jobs/${orderId}/complete`, courierToken, { method: 'POST', body: JSON.stringify({ otp }) })).status, 200);

    assert.equal((await api('/api/admin/overview', customerToken)).status, 403);
    assert.equal((await api(`/api/vendor/orders/${orderId}/accept`, customerToken, { method: 'POST' })).status, 403);
    assert.equal((await api(`/api/courier/jobs/${orderId}/complete`, customerToken, { method: 'POST', body: JSON.stringify({ otp }) })).status, 403);
    assert.equal((await api('/api/admin/overview', vendorToken)).status, 403);
    assert.equal((await api('/api/admin/overview', courierToken)).status, 403);

    const ledger = await pool.query<{ entry_type: string; direction: string }>(
      `SELECT entry_type, direction FROM ledger_entries
       WHERE order_id = $1 AND entry_type IN ('VENDOR_EARNING', 'COURIER_EARNING', 'PLATFORM_COMMISSION')`,
      [orderId],
    );
    assert.deepEqual(ledger.rows.map(({ entry_type, direction }) => `${entry_type}:${direction}`).sort(), [
      'COURIER_EARNING:CREDIT',
      'COURIER_EARNING:DEBIT',
      'PLATFORM_COMMISSION:CREDIT',
      'PLATFORM_COMMISSION:DEBIT',
      'VENDOR_EARNING:CREDIT',
      'VENDOR_EARNING:DEBIT',
    ]);
  });

  test('multi-role lifecycle timeout, refund, audit, event, and duplicate refund isolation', async (context) => {
    if (!infrastructureAvailable) {
      context.skip('PostgreSQL/PostGIS or Redis unavailable');
      return;
    }
    const secondVendorLogin = await api<{ token: string }>('/api/auth/login', undefined, { method: 'POST', body: JSON.stringify({ email: `${prefix}-vendor@example.test`, password: 'Lifecycle-Vendor-Password-123' }) });
    assert.equal(secondVendorLogin.status, 200);

    const created = await api<{ id: string; subtotalKobo: number; deliveryFeeKobo: number }>('/api/orders', customerToken, {
      method: 'POST',
      body: JSON.stringify({
        vendorId,
        pickupAddress: 'Timeout pickup, Mararaba',
        pickupLatitude: 8.9912,
        pickupLongitude: 7.6031,
        deliveryAddress: 'Timeout delivery, Karu',
        deliveryLatitude: 9.0095,
        deliveryLongitude: 7.5624,
        items: [{ service: 'WASH_AND_FOLD', quantity: 1 }],
      }),
    });
    assert.equal(created.status, 201);
    const orderId = created.payload.id;
    orderIds.push(orderId);

    await pool.query(`UPDATE orders SET payment_status = 'PAID', vendor_response_deadline = NOW() - INTERVAL '1 second' WHERE id = $1`, [orderId]);
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'PAYSTACK', $2, $3, 'SUCCESS')`,
      [orderId, `${prefix}-timeout-${randomUUID()}`, created.payload.subtotalKobo + created.payload.deliveryFeeKobo],
    );
    const timeoutModule = await import('./orders.js');
    const expired = await timeoutModule.expireUnacceptedPaidOrders();
    assert.ok(expired.some((order) => order.id === orderId));

    const statusEvent = new Promise<boolean>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Refund Socket.IO status event timed out')), 5000);
      socket?.once('order:status', (event: { id: string; status?: string }) => {
        clearTimeout(timeout);
        resolve(event.id === orderId && event.status === 'CANCELLED');
      });
    });
    const refund = await api(`/api/admin/refunds/${orderId}/confirm`, adminToken, {
      method: 'POST',
      body: JSON.stringify({ refundReference: `${prefix}-refund`, reason: 'Vendor acceptance deadline expired' }),
    });
    assert.equal(refund.status, 200);
    assert.equal(await statusEvent, true);

    const duplicate = await api(`/api/admin/refunds/${orderId}/confirm`, adminToken, {
      method: 'POST',
      body: JSON.stringify({ refundReference: `${prefix}-refund-duplicate`, reason: 'Duplicate operator refund attempt' }),
    });
    assert.equal(duplicate.status, 409);

    const audit = await pool.query<{ action: string }>(
      `SELECT action FROM admin_audit_log WHERE target_type = 'order' AND target_id = $1`,
      [orderId],
    );
    assert.ok(audit.rows.some(({ action }) => action === 'order.refund.confirm'));

    assert.equal((await api(`/api/operations/orders/${orderId}/refund`, vendorToken, {
      method: 'POST',
      body: JSON.stringify({ refundReference: `${prefix}-vendor-refund`, reason: 'Unauthorized attempt' }),
    })).status, 403);
    assert.equal((await api(`/api/admin/refunds/${orderId}/confirm`, customerToken, {
      method: 'POST',
      body: JSON.stringify({ refundReference: `${prefix}-customer-refund`, reason: 'Unauthorized attempt' }),
    })).status, 403);
  });
}
