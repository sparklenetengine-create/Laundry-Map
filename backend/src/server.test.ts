import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import type { AddressInfo } from 'node:net';
import jwt from 'jsonwebtoken';
import { io as createClient, type Socket } from 'socket.io-client';
import { after, test } from 'node:test';

const testSecret = 'laundry-map-api-test-secret-with-more-than-32-characters';
process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = testSecret;
process.env.OTP_ENCRYPTION_KEY = 'laundry-map-api-test-otp-key-material-over-32-bytes';
process.env.DATABASE_URL = 'postgres://laundry:laundry@127.0.0.1:5432/laundry_map';
process.env.REDIS_URL = 'redis://127.0.0.1:6379';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.NEXT_PUBLIC_API_URL = 'http://localhost:4000';

const { closeServerDependencies, httpServer } = await import('./server.js');
const server = httpServer;
await new Promise<void>((resolve, reject) => {
  server.once('error', reject);
  server.listen(0, '127.0.0.1', resolve);
});
const address = server.address() as AddressInfo;
const apiUrl = `http://127.0.0.1:${address.port}`;
const customerToken = jwt.sign({ role: 'CUSTOMER' }, testSecret, { subject: '7d9d3e51-0912-45ab-8c6a-c41c9e431171', expiresIn: '5m' });
let socket: Socket | undefined;

after(async () => {
  socket?.close();
  await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  await closeServerDependencies();
});

test('courier status endpoint enforces courier authorization', async () => {
  const anonymous = await fetch(`${apiUrl}/api/courier/status`);
  assert.equal(anonymous.status, 401);
  const customer = await fetch(`${apiUrl}/api/courier/status`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(customer.status, 403);
});

test('health endpoint responds over HTTP without data services', async () => {
  const latencies: number[] = [];
  for (let attempt = 0; attempt < 10; attempt += 1) {
    const startedAt = performance.now();
    const response = await fetch(`${apiUrl}/health/live`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { status: 'ok' });
    latencies.push(performance.now() - startedAt);
  }
  const sorted = [...latencies].sort((left, right) => left - right);
  const percentile = (value: number) => sorted[Math.ceil(value * sorted.length) - 1];
  console.info(`METRIC API_GET_HEALTH_LIVE_P50_MS=${percentile(0.5).toFixed(2)} API_GET_HEALTH_LIVE_P95_MS=${percentile(0.95).toFixed(2)} SAMPLES=${latencies.length}`);
});

test('Render health endpoint returns the canonical status response', async () => {
  const response = await fetch(`${apiUrl}/health`);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), { status: 'ok' });
});

test('/api/health reports database connectivity and a timestamp', async () => {
  const response = await fetch(`${apiUrl}/api/health`);
  assert.ok([200, 503].includes(response.status));
  const payload = await response.json() as { status: string; db: string; timestamp: string };
  assert.match(payload.timestamp, /^\d{4}-\d\d-\d\dT/);
  if (response.status === 200) assert.deepEqual(payload, { status: 'ok', db: 'connected', timestamp: payload.timestamp });
  else assert.deepEqual(payload, { status: 'unavailable', db: 'disconnected', timestamp: payload.timestamp });
});

test('malformed JSON request bodies return a structured client error', async () => {
  const response = await fetch(`${apiUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{',
  });
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invalid JSON request body' });
});

test('oversized JSON request bodies return a structured payload-too-large error', async () => {
  const response = await fetch(`${apiUrl}/api/auth/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ value: 'x'.repeat(33 * 1024) }),
  });
  assert.equal(response.status, 413);
  assert.deepEqual(await response.json(), { error: 'Request body too large' });
});

test('vendor search rejects invalid coordinates before querying the database', async () => {
  const response = await fetch(`${apiUrl}/api/vendors?latitude=91&longitude=7.6`);
  assert.equal(response.status, 400);
  assert.deepEqual(await response.json(), { error: 'Invalid coordinates' });
});

test('authenticated order creation rejects invalid payloads before database access', async () => {
  const response = await fetch(`${apiUrl}/api/orders`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ vendorId: 'not-a-uuid' }),
  });
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error, 'Invalid order');
});

test('vendor catalog and payment verification routes enforce account roles', async () => {
  const vendorCatalog = await fetch(`${apiUrl}/api/vendor/catalog`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(vendorCatalog.status, 403);

  const adminToken = jwt.sign({ role: 'ADMIN' }, testSecret, { subject: '7d9d3e51-0912-45ab-8c6a-c41c9e431173', expiresIn: '5m' });
  const adminPaymentVerification = await fetch(`${apiUrl}/api/payments/verify/lm_test_reference`, {
    headers: { Authorization: `Bearer ${adminToken}` },
  });
  assert.equal(adminPaymentVerification.status, 403);
});

test('refund confirmation requires an authenticated operations account', async () => {
  const unauthenticated = await fetch(`${apiUrl}/api/operations/orders/not-a-uuid/refund`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ refundReference: 'provider-refund-1', reason: 'Confirmed by operations' }),
  });
  assert.equal(unauthenticated.status, 401);

  const customerRequest = await fetch(`${apiUrl}/api/operations/orders/not-a-uuid/refund`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${customerToken}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ refundReference: 'provider-refund-1', reason: 'Confirmed by operations' }),
  });
  assert.equal(customerRequest.status, 403);
});

test('ledger balance endpoints enforce persona authorization', async () => {
  const unauthenticated = await fetch(`${apiUrl}/api/vendor/balance`);
  assert.equal(unauthenticated.status, 401);
  const vendorToken = jwt.sign({ role: 'VENDOR' }, testSecret, { subject: '7d9d3e51-0912-45ab-8c6a-c41c9e431172', expiresIn: '5m' });
  const customerAsVendor = await fetch(`${apiUrl}/api/vendor/balance`, {
    headers: { Authorization: `Bearer ${customerToken}` },
  });
  assert.equal(customerAsVendor.status, 403);
  const courierAsAdmin = await fetch(`${apiUrl}/api/admin/ledger`, {
    headers: { Authorization: `Bearer ${vendorToken}` },
  });
  assert.equal(courierAsAdmin.status, 403);
});

test('preflight permits the deployed frontend origin and pending partners cannot use APIs', async () => {
  const preflight = await fetch(`${apiUrl}/api/auth/register`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://laundry-map-alpha.vercel.app',
      'Access-Control-Request-Method': 'POST',
      'Access-Control-Request-Headers': 'content-type',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://laundry-map-alpha.vercel.app');
  assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /POST/);
  assert.match(preflight.headers.get('access-control-allow-headers') ?? '', /authorization/i);

  const previewPreflight = await fetch(`${apiUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://laundry-map-git-main.vercel.app',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(previewPreflight.status, 204);
  assert.equal(previewPreflight.headers.get('access-control-allow-origin'), 'https://laundry-map-git-main.vercel.app');

  const rejectedOrigin = await fetch(`${apiUrl}/api/auth/login`, {
    method: 'OPTIONS',
    headers: {
      Origin: 'https://unrelated.example.com',
      'Access-Control-Request-Method': 'POST',
    },
  });
  assert.equal(rejectedOrigin.headers.get('access-control-allow-origin'), null);

  const pendingVendorToken = jwt.sign(
    { role: 'VENDOR', registrationPending: true },
    testSecret,
    { subject: '7d9d3e51-0912-45ab-8c6a-c41c9e431174', expiresIn: '5m' },
  );
  const pendingRequest = await fetch(`${apiUrl}/api/vendor/catalog`, {
    headers: { Authorization: `Bearer ${pendingVendorToken}` },
  });
  assert.equal(pendingRequest.status, 403);
  assert.deepEqual(await pendingRequest.json(), { error: 'Partner account is awaiting approval' });
});

test('all admin and operations routes reject unauthenticated and non-admin callers', async () => {
  const adminRoutes: { method: string; path: string }[] = [
    { method: 'GET', path: '/api/admin/overview' },
    { method: 'GET', path: '/api/admin/metrics' },
    { method: 'GET', path: '/api/admin/audit' },
    { method: 'GET', path: '/api/admin/users' },
    { method: 'PATCH', path: '/api/admin/users/7d9d3e51-0912-45ab-8c6a-c41c9e431171/status' },
    { method: 'GET', path: '/api/admin/vendors' },
    { method: 'PATCH', path: '/api/admin/vendors/7d9d3e51-0912-45ab-8c6a-c41c9e431171/status' },
    { method: 'GET', path: '/api/admin/couriers' },
    { method: 'PATCH', path: '/api/admin/couriers/7d9d3e51-0912-45ab-8c6a-c41c9e431171/status' },
    { method: 'GET', path: '/api/admin/ledger' },
    { method: 'POST', path: '/api/admin/payouts/VENDOR/7d9d3e51-0912-45ab-8c6a-c41c9e431171/confirm' },
    { method: 'GET', path: '/api/admin/orders' },
    { method: 'POST', path: '/api/admin/orders/7d9d3e51-0912-45ab-8c6a-c41c9e431171/assign' },
    { method: 'GET', path: '/api/admin/refunds' },
    { method: 'GET', path: '/api/admin/payments' },
    { method: 'GET', path: '/api/admin/disputes' },
    { method: 'PATCH', path: '/api/admin/disputes/7d9d3e51-0912-45ab-8c6a-c41c9e431171' },
    { method: 'PUT', path: '/api/admin/settings/corridor' },
    { method: 'PUT', path: '/api/admin/settings' },
    { method: 'GET', path: '/api/admin/settings' },
    { method: 'PUT', path: '/api/admin/pricing/7d9d3e51-0912-45ab-8c6a-c41c9e431171/WASH_AND_FOLD' },
    { method: 'POST', path: '/api/admin/refunds/7d9d3e51-0912-45ab-8c6a-c41c9e431171/confirm' },
    { method: 'POST', path: '/api/operations/orders/7d9d3e51-0912-45ab-8c6a-c41c9e431171/refund' },
  ];

  for (const route of adminRoutes) {
    const unauthenticated = await fetch(`${apiUrl}${route.path}`, { method: route.method });
    assert.equal(unauthenticated.status, 401, `${route.method} ${route.path} must reject anonymous requests`);

    const nonAdmin = await fetch(`${apiUrl}${route.path}`, {
      method: route.method,
      headers: { Authorization: `Bearer ${customerToken}`, 'Content-Type': 'application/json' },
      body: route.method === 'GET' ? undefined : JSON.stringify({}),
    });
    assert.equal(nonAdmin.status, 403, `${route.method} ${route.path} must reject customer JWTs`);
  }
});

test('authenticated Socket.IO health ping returns an acknowledgement', async () => {
  socket = createClient(apiUrl, { auth: { token: customerToken }, transports: ['websocket'], reconnection: false });
  await new Promise<void>((resolve, reject) => {
    const timeout = setTimeout(() => reject(new Error('Socket.IO connection timed out')), 5000);
    socket?.once('connect', () => { clearTimeout(timeout); resolve(); });
    socket?.once('connect_error', (error) => { clearTimeout(timeout); reject(error); });
  });

  const roundTripMs = await new Promise<number>((resolve, reject) => {
    const startedAt = performance.now();
    socket?.timeout(5000).emit('health:ping', (error: Error | null, result?: { timestamp: number }) => {
      if (error) return reject(error);
      if (!result || result.timestamp <= 0) return reject(new Error('Invalid Socket.IO ping acknowledgement'));
      resolve(performance.now() - startedAt);
    });
  });
  console.info(`METRIC SOCKET_IO_PING_RTT_MS=${roundTripMs.toFixed(2)} TRANSPORT=websocket`);
  assert.ok(roundTripMs >= 0);
  socket.close();
  socket = undefined;
});
