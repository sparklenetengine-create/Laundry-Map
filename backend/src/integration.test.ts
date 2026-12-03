import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import jwt from 'jsonwebtoken';
import { Redis } from 'ioredis';
import { createAdapter } from '@socket.io/redis-adapter';
import { Server } from 'socket.io';
import { io as createClient, type Socket } from 'socket.io-client';
import { after, before, test } from 'node:test';
import { withTestDatabaseCleanup } from './test-database-cleanup.js';

const enabled = process.env.RUN_INTEGRATION_TESTS === 'true';

if (!enabled) {
  test('PostgreSQL/PostGIS/Redis integration tests (set RUN_INTEGRATION_TESTS=true)', { skip: true }, () => {});
} else {
  process.env.NODE_ENV = 'test';
  process.env.JWT_SECRET ??= 'laundry-map-integration-jwt-secret-over-32-bytes';
  process.env.OTP_ENCRYPTION_KEY ??= 'laundry-map-integration-otp-key-over-32-bytes';
  process.env.DATABASE_URL ??= 'postgres://laundry:laundry@127.0.0.1:5432/laundry_map';
  process.env.REDIS_URL ??= 'redis://127.0.0.1:6379';
  process.env.WEB_ORIGIN ??= 'http://localhost:3000';
  process.env.NEXT_PUBLIC_API_URL ??= 'http://localhost:4000';

  const { pool } = await import('./db.js');
  const { createOrder: createOrderRecord, expireUnacceptedPaidOrders, listCustomerOrders, listVendors } = await import('./orders.js');
  const { assignCourier, completeDelivery, confirmOperationsRefund } = await import('./orders.js');
  const { parsePaymentEvent, processPaymentEvent } = await import('./payment-events.js');
  const { closeServerDependencies, httpServer } = await import('./server.js');

  const prefix = `integration-${randomUUID()}`;
  const userIds: string[] = [];
  const orderIds: string[] = [];
  let customerId = '';
  let otherCustomerId = '';
  let vendorUserId = '';
  let vendorId = '';
  let courierIds: string[] = [];
  let adminId = '';
  let apiUrl = '';
  let customerSocket: Socket | undefined;
  let otherSocket: Socket | undefined;
  let fanoutServer: Server | undefined;
  let fanoutRedis: Redis | undefined;
  let fanoutRedisSub: Redis | undefined;

  async function createUser(name: string, role: string) {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO users (full_name, email, phone, password_hash, role)
       VALUES ($1, $2, $3, 'integration-test-only', $4) RETURNING id`,
      [name, `${prefix}-${name}@example.test`, `+234${String(Date.now()).slice(-10)}${String(userIds.length).padStart(2, '0')}`, role],
    );
    const id = result.rows[0].id;
    userIds.push(id);
    return id;
  }

  async function createTestOrder() {
    const order = await createOrderRecord({
      customerId,
      vendorId,
      pickupAddress: 'Test pickup, Mararaba',
      pickupLatitude: 8.9912,
      pickupLongitude: 7.6031,
      deliveryAddress: 'Test delivery, Karu',
      deliveryLatitude: 9.0095,
      deliveryLongitude: 7.5624,
      items: [{ service: 'WASH_AND_FOLD', quantity: 2 }],
    });
    orderIds.push(order.id);
    return order;
  }

  async function createUnpaidOrder() {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO orders (
         customer_id, vendor_id, pickup_address, pickup_location,
         delivery_address, delivery_location, subtotal_kobo, commission_kobo
       ) VALUES (
         $1, $2, 'Test pickup', ST_SetSRID(ST_MakePoint(7.6031, 8.9912), 4326)::geography,
         'Test delivery', ST_SetSRID(ST_MakePoint(7.5624, 9.0095), 4326)::geography, 250000, 37500
       ) RETURNING id`,
      [customerId, vendorId],
    );
    orderIds.push(result.rows[0].id);
    return result.rows[0].id;
  }

  function token(userId: string, role: string) {
    return jwt.sign({ role }, process.env.JWT_SECRET!, { subject: userId, expiresIn: '5m' });
  }

  async function connectSocket(authToken: string) {
    const socket = createClient(apiUrl, { auth: { token: authToken }, transports: ['websocket'], reconnection: false });
    await new Promise<void>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Socket.IO integration connection timed out')), 5000);
      socket.once('connect', () => { clearTimeout(timeout); resolve(); });
      socket.once('connect_error', (error) => { clearTimeout(timeout); reject(error); });
    });
    return socket;
  }

  async function subscribe(socket: Socket, orderId: string) {
    return new Promise<{ ok: boolean }>((resolve, reject) => {
      socket.timeout(5000).emit('order:subscribe', orderId, (error: Error | null, result?: { ok: boolean }) => {
        if (error) return reject(error);
        if (!result) return reject(new Error('Socket.IO subscription acknowledgement missing'));
        resolve(result);
      });
    });
  }

  before(async () => {
    const migrations = await pool.query<{ name: string }>(
      'SELECT name FROM laundry_map_schema_migrations ORDER BY name',
    );
    assert.deepEqual(migrations.rows.map(({ name }) => name), [
      '001_init.sql',
      '002_payment_reconciliation.sql',
      '003_operations_refunds.sql',
      '004_admin_auth_hardening.sql',
      '005_marketplace_splits_ledger.sql',
      '006_courier_service_zone.sql',
      '007_corridor_zones.sql',
      '008_portal_features.sql',
      '009_schema_safety.sql',
    ]);

    customerId = await createUser('Customer', 'CUSTOMER');
    otherCustomerId = await createUser('OtherCustomer', 'CUSTOMER');
    vendorUserId = await createUser('Vendor', 'VENDOR');
    courierIds = [await createUser('CourierOne', 'COURIER'), await createUser('CourierTwo', 'COURIER')];
    adminId = await createUser('OperationsAdmin', 'ADMIN');
    const vendor = await pool.query<{ id: string }>(
      `INSERT INTO vendors (user_id, business_name, address, location)
       VALUES ($1, 'Integration Laundry', 'Mararaba', ST_SetSRID(ST_MakePoint(7.6031, 8.9912), 4326)::geography)
       RETURNING id`,
      [vendorUserId],
    );
    vendorId = vendor.rows[0].id;
    await pool.query(
      `INSERT INTO vendor_service_prices (vendor_id, service, price_kobo)
       VALUES ($1, 'WASH_AND_FOLD', 1250)`,
      [vendorId],
    );
    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject);
      httpServer.listen(0, '127.0.0.1', resolve);
    });
    const address = httpServer.address();
    assert.ok(address && typeof address !== 'string');
    apiUrl = `http://127.0.0.1:${address.port}`;
  });

  after(async () => {
    customerSocket?.close();
    otherSocket?.close();
    if (fanoutServer) {
      await new Promise<void>((resolve) => fanoutServer?.close(() => resolve()));
    }
    await Promise.all([fanoutRedis?.quit(), fanoutRedisSub?.quit()]);
    try {
      await withTestDatabaseCleanup(pool, async (client) => {
        await client.query('DELETE FROM admin_audit_log WHERE actor_id = ANY($1::uuid[])', [userIds]);
        await client.query('DELETE FROM ledger_entries WHERE order_id = ANY($1::uuid[])', [orderIds]);
        await client.query('DELETE FROM payment_reconciliation_events WHERE order_id = ANY($1::uuid[])', [orderIds]);
        await client.query('DELETE FROM payment_webhook_events WHERE event_id LIKE $1', [`${prefix}%`]);
        await client.query('DELETE FROM payments WHERE order_id = ANY($1::uuid[])', [orderIds]);
        await client.query('DELETE FROM orders WHERE id = ANY($1::uuid[])', [orderIds]);
        await client.query('DELETE FROM vendors WHERE user_id = ANY($1::uuid[])', [userIds]);
        await client.query('DELETE FROM couriers WHERE user_id = ANY($1::uuid[])', [userIds]);
        await client.query('DELETE FROM users WHERE id = ANY($1::uuid[])', [userIds]);
      });
    } finally {
      await new Promise<void>((resolve, reject) => {
        if (!httpServer.listening) return resolve();
        httpServer.close((error) => error ? reject(error) : resolve());
      });
      await closeServerDependencies();
    }
  });

  test('migrations install the PostGIS geography schema and nearby vendor lookup', async () => {
    const column = await pool.query<{ type: string }>(
      `SELECT format_type(a.atttypid, a.atttypmod) AS type
       FROM pg_attribute a
       WHERE a.attrelid = 'vendors'::regclass AND a.attname = 'location'`,
    );
    assert.match(column.rows[0].type, /^geography\(Point,4326\)$/i);
    const vendors = await listVendors(8.9912, 7.6031);
    assert.ok(vendors.some((vendor) => vendor.id === vendorId));
    await pool.query("UPDATE vendors SET approval_status = 'PENDING_APPROVAL' WHERE id = $1", [vendorId]);
    assert.ok(!(await listVendors(8.9912, 7.6031)).some((vendor) => vendor.id === vendorId));
    await pool.query("UPDATE vendors SET approval_status = 'ACTIVE', service_radius_meters = 1000 WHERE id = $1", [vendorId]);
    assert.ok(!(await listVendors(8.95, 7.6031)).some((vendor) => vendor.id === vendorId));
    await pool.query("UPDATE vendors SET service_radius_meters = 15000 WHERE id = $1", [vendorId]);
  });

  test('creates priced orders transactionally, protects courier assignment, and verifies delivery OTP independently of JWT rotation', async () => {
    const ordersBefore = await pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM orders WHERE customer_id = $1',
      [customerId],
    );
    await assert.rejects(createOrderRecord({
      customerId,
      vendorId,
      pickupAddress: 'Test pickup, Mararaba',
      pickupLatitude: 8.9912,
      pickupLongitude: 7.6031,
      deliveryAddress: 'Test delivery, Karu',
      deliveryLatitude: 9.0095,
      deliveryLongitude: 7.5624,
      items: [{ service: 'WASH_AND_FOLD', quantity: 101 }],
    }));
    const ordersAfterRollback = await pool.query<{ count: string }>(
      'SELECT COUNT(*) AS count FROM orders WHERE customer_id = $1',
      [customerId],
    );
    assert.equal(ordersAfterRollback.rows[0].count, ordersBefore.rows[0].count);

    const order = await createTestOrder();
    assert.equal(order.subtotalKobo, 2500);
    assert.equal(order.commissionKobo, 375);
    const orderRows = await pool.query<{ item_count: string; history_count: string; subtotal_kobo: string }>(
      `SELECT (SELECT COUNT(*) FROM order_items WHERE order_id = $1) AS item_count,
              (SELECT COUNT(*) FROM order_status_history WHERE order_id = $1) AS history_count,
              subtotal_kobo
       FROM orders WHERE id = $1`,
      [order.id],
    );
    assert.equal(Number(orderRows.rows[0].item_count), 1);
    assert.equal(Number(orderRows.rows[0].history_count), 1);
    assert.equal(orderRows.rows[0].subtotal_kobo, '2500');
    const originalJwtSecret = process.env.JWT_SECRET;
    try {
      process.env.JWT_SECRET = 'rotated-jwt-secret-that-must-not-break-otp-decryption';
      const customerOrders = await listCustomerOrders(customerId);
      assert.equal(customerOrders.find((entry) => entry.id === order.id)?.deliveryOtp, order.deliveryOtp);
    } finally {
      process.env.JWT_SECRET = originalJwtSecret;
    }

    await pool.query(
      `UPDATE orders SET payment_status = 'PAID', vendor_accepted_at = NOW() WHERE id = $1`,
      [order.id],
    );
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'PAYSTACK', $2, 2500, 'SUCCESS')`,
      [order.id, `${prefix}-otp-payment`],
    );
    const claims = await Promise.allSettled(courierIds.map((courierId) => assignCourier(order.id, courierId)));
    assert.equal(claims.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(claims.filter((result) => result.status === 'rejected').length, 1);
    const winningCourier = claims.find((result) => result.status === 'fulfilled');
    assert.ok(winningCourier && winningCourier.status === 'fulfilled');
    await pool.query(
      `UPDATE orders SET status = 'DRIVER_ASSIGNED_FOR_DROPOFF' WHERE id = $1`,
      [order.id],
    );
    const incorrectOtp = order.deliveryOtp === '000000' ? '000001' : '000000';
    await assert.rejects(completeDelivery(order.id, winningCourier.value.courierId, incorrectOtp), /INVALID_OTP/);
    const completed = await completeDelivery(order.id, winningCourier.value.courierId, order.deliveryOtp);
    assert.equal(completed.status, 'DELIVERED');
    const earningEntries = await pool.query<{ entry_type: string; direction: string }>(
      `SELECT entry_type, direction FROM ledger_entries
       WHERE order_id = $1 AND entry_type IN ('VENDOR_EARNING', 'COURIER_EARNING', 'PLATFORM_COMMISSION')`,
      [order.id],
    );
    assert.equal(earningEntries.rows.filter(({ direction }) => direction === 'CREDIT').length, 3);
    assert.equal(earningEntries.rows.filter(({ direction }) => direction === 'DEBIT').length, 3);
  });

  test('expires unaccepted paid orders and allows operations to confirm and audit completed refunds', async () => {
    const orderId = await createTestOrder().then(({ id }) => id);
    await pool.query(
      `UPDATE orders SET payment_status = 'PAID', vendor_response_deadline = NOW() - INTERVAL '1 second'
       WHERE id = $1`,
      [orderId],
    );
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'PAYSTACK', $2, 2500, 'SUCCESS')`,
      [orderId, `${prefix}-timeout-payment`],
    );
    const expired = await expireUnacceptedPaidOrders();
    assert.ok(expired.some(({ id }) => id === orderId));
    const timeoutLog = await pool.query<{ reason: string }>(
      'SELECT reason FROM payment_reconciliation_events WHERE order_id = $1',
      [orderId],
    );
    assert.ok(timeoutLog.rows.some(({ reason }) => reason === 'VENDOR_ACCEPTANCE_TIMEOUT'));

    const refund = await confirmOperationsRefund(orderId, adminId, `${prefix}-refund-1`, 'Vendor did not accept within the response window');
    assert.equal(refund.paymentStatus, 'REFUNDED');
    const persisted = await pool.query<{ status: string; payment_status: string; payment_reconciliation_required: boolean }>(
      `SELECT o.status, o.payment_status, o.payment_reconciliation_required
       FROM orders o WHERE o.id = $1`,
      [orderId],
    );
    assert.deepEqual(persisted.rows[0], {
      status: 'CANCELLED',
      payment_status: 'REFUNDED',
      payment_reconciliation_required: false,
    });
    const refundLog = await pool.query<{ details: { actorId: string; refundReference: string } }>(
      `SELECT details FROM payment_reconciliation_events
       WHERE order_id = $1 AND reason = 'OPERATIONS_REFUND_CONFIRMED'`,
      [orderId],
    );
    assert.equal(refundLog.rows[0].details.actorId, adminId);
    assert.equal(refundLog.rows[0].details.refundReference, `${prefix}-refund-1`);
    const reversalEntries = await pool.query<{ direction: string }>(
      `SELECT direction FROM ledger_entries
       WHERE order_id = $1 AND entry_type = 'REFUND_REVERSAL'`,
      [orderId],
    );
    assert.equal(reversalEntries.rows.length, 2);
  });

  test('records webhook idempotency, amount mismatch, and late cancelled payment reconciliation', async () => {
    const validOrder = await createUnpaidOrder();
    const validReference = `${prefix}-valid-reference`;
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'PAYSTACK', $2, 250000, 'INITIALIZED')`,
      [validOrder, validReference],
    );
    const validRaw = Buffer.from(JSON.stringify({
      event: 'charge.success',
      data: { id: `${prefix}-valid-event`, reference: validReference, amount: 250000, currency: 'NGN' },
    }));
    const validEvent = parsePaymentEvent('PAYSTACK', validRaw);
    assert.ok(validEvent);
    assert.equal((await processPaymentEvent('PAYSTACK', validEvent, validRaw)).result, 'confirmed');
    assert.equal((await processPaymentEvent('PAYSTACK', validEvent, validRaw)).result, 'duplicate');

    const mismatchOrder = await createUnpaidOrder();
    const mismatchReference = `${prefix}-mismatch-reference`;
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'PAYSTACK', $2, 250000, 'INITIALIZED')`,
      [mismatchOrder, mismatchReference],
    );
    const mismatchRaw = Buffer.from(JSON.stringify({
      event: 'charge.success',
      data: { id: `${prefix}-mismatch-event`, reference: mismatchReference, amount: 250100, currency: 'NGN' },
    }));
    const mismatchEvent = parsePaymentEvent('PAYSTACK', mismatchRaw);
    assert.ok(mismatchEvent);
    assert.equal((await processPaymentEvent('PAYSTACK', mismatchEvent, mismatchRaw)).result, 'reconciliation_required');

    const lateOrder = await createUnpaidOrder();
    const lateReference = `${prefix}-late-reference`;
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'FLUTTERWAVE', $2, 250000, 'INITIALIZED')`,
      [lateOrder, lateReference],
    );
    await pool.query(`UPDATE orders SET status = 'CANCELLED' WHERE id = $1`, [lateOrder]);
    const lateRaw = Buffer.from(JSON.stringify({
      event: 'charge.completed',
      data: { id: `${prefix}-late-event`, tx_ref: lateReference, amount: '2500.00', currency: 'NGN', status: 'successful' },
    }));
    const lateEvent = parsePaymentEvent('FLUTTERWAVE', lateRaw);
    assert.ok(lateEvent);
    assert.equal((await processPaymentEvent('FLUTTERWAVE', lateEvent, lateRaw)).result, 'reconciliation_required');

    const reasons = await pool.query<{ reason: string }>(
      `SELECT reason FROM payment_reconciliation_events
       WHERE order_id = ANY($1::uuid[])`,
      [[mismatchOrder, lateOrder]],
    );
    assert.ok(reasons.rows.some(({ reason }) => reason === 'PROVIDER_AMOUNT_OR_CURRENCY_MISMATCH'));
    assert.ok(reasons.rows.some(({ reason }) => reason === 'PAYMENT_RECEIVED_AFTER_ORDER_CANCELLATION'));
  });

  test('authorizes Socket.IO order rooms and relays room events through the Redis adapter', async () => {
    const orderId = await createUnpaidOrder();
    customerSocket = await connectSocket(token(customerId, 'CUSTOMER'));
    otherSocket = await connectSocket(token(otherCustomerId, 'CUSTOMER'));
    assert.deepEqual(await subscribe(customerSocket, orderId), { ok: true });
    assert.deepEqual(await subscribe(otherSocket, orderId), { ok: false });

    fanoutRedis = new Redis(process.env.REDIS_URL!);
    fanoutRedisSub = fanoutRedis.duplicate();
    await Promise.all([fanoutRedis.ping(), fanoutRedisSub.ping()]);
    const emitterHttpServer = createServer();
    fanoutServer = new Server(emitterHttpServer);
    fanoutServer.adapter(createAdapter(fanoutRedis, fanoutRedisSub));
    await new Promise<void>((resolve, reject) => {
      emitterHttpServer.once('error', reject);
      emitterHttpServer.listen(0, '127.0.0.1', resolve);
    });
    const received = new Promise<{ message: string }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Redis adapter fan-out timed out')), 5000);
      customerSocket?.once('integration:fanout', (payload: { message: string }) => {
        clearTimeout(timeout);
        resolve(payload);
      });
    });
    fanoutServer.to(`order:${orderId}`).emit('integration:fanout', { message: 'cross-instance' });
    assert.deepEqual(await received, { message: 'cross-instance' });
  });

  test('restricts refund confirmation to admin and emits the resulting order status', async () => {
    const order = await createTestOrder();
    await pool.query(
      `UPDATE orders SET payment_status = 'PAID', payment_reconciliation_required = TRUE
       WHERE id = $1`,
      [order.id],
    );
    await pool.query(
      `INSERT INTO payments (order_id, provider, provider_reference, amount_kobo, status)
       VALUES ($1, 'PAYSTACK', $2, 2500, 'SUCCESS')`,
      [order.id, `${prefix}-route-payment`],
    );
    assert.deepEqual(await subscribe(customerSocket!, order.id), { ok: true });
    const path = `${apiUrl}/api/operations/orders/${order.id}/refund`;
    const requestBody = JSON.stringify({ refundReference: `${prefix}-route-refund`, reason: 'Operations confirmed refund' });
    const forbidden = await fetch(path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token(customerId, 'CUSTOMER')}`, 'Content-Type': 'application/json' },
      body: requestBody,
    });
    assert.equal(forbidden.status, 403);

    const statusEvent = new Promise<{ id: string; paymentStatus: string; status: string; paymentReconciliationRequired: boolean }>((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('Refund status event timed out')), 5000);
      customerSocket?.once('order:status', (event: { id: string; paymentStatus: string; status: string; paymentReconciliationRequired: boolean }) => {
        if (event.id !== order.id) return;
        clearTimeout(timeout);
        resolve(event);
      });
    });
    const response = await fetch(path, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token(adminId, 'ADMIN')}`, 'Content-Type': 'application/json' },
      body: requestBody,
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await statusEvent, {
      id: order.id,
      paymentStatus: 'REFUNDED',
      status: 'CANCELLED',
      paymentReconciliationRequired: false,
    });
  });
}
