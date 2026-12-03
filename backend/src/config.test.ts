import assert from 'node:assert/strict';
import test from 'node:test';

process.env.NODE_ENV = 'test';
process.env.JWT_SECRET = 'laundry-map-config-test-secret-with-more-than-32-characters';
process.env.OTP_ENCRYPTION_KEY = 'laundry-map-otp-test-key-material-more-than-32-bytes';
process.env.WEB_ORIGIN = 'http://localhost:3000';
process.env.NEXT_PUBLIC_API_URL = 'http://localhost:4000';

const { validateRuntimeEnvironment } = await import('./config.js');

const validProductionEnvironment: NodeJS.ProcessEnv = {
  NODE_ENV: 'production',
  JWT_SECRET: 'production-secret-value-with-at-least-thirty-two-characters',
  OTP_ENCRYPTION_KEY: 'production-otp-encryption-key-material-with-at-least-32-bytes',
  WEB_ORIGIN: 'https://laundry.example.com',
  NEXT_PUBLIC_API_URL: 'https://api.laundry.example.com',
  COURIER_FEE_KOBO: '150000',
  TRUST_PROXY: '1',
};

test('requires a JWT secret with at least 32 characters', () => {
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    JWT_SECRET: 'too-short',
  }), /JWT_SECRET/);
});

test('rejects example secrets that were not replaced', () => {
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    JWT_SECRET: 'replace-this-with-a-random-secret-of-at-least-32-characters',
  }), /JWT_SECRET/);
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    OTP_ENCRYPTION_KEY: 'replace-with-a-random-key-of-at-least-32-bytes',
  }), /OTP_ENCRYPTION_KEY/);
});

test('requires a separate OTP encryption key with at least 32 bytes', () => {
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    OTP_ENCRYPTION_KEY: 'too-short',
  }), /OTP_ENCRYPTION_KEY/);
});

test('requires a configured positive safe courier fee in production', () => {
  const { COURIER_FEE_KOBO: _fee, ...missingFee } = validProductionEnvironment;
  assert.throws(() => validateRuntimeEnvironment(missingFee), /COURIER_FEE_KOBO/);
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    COURIER_FEE_KOBO: '0',
  }), /COURIER_FEE_KOBO/);
});

test('requires HTTPS origins and a trusted proxy setting in production', () => {
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    WEB_ORIGIN: 'http://laundry.example.com',
  }), /WEB_ORIGIN/);
  assert.throws(() => validateRuntimeEnvironment({
    ...validProductionEnvironment,
    NEXT_PUBLIC_API_URL: 'http://api.laundry.example.com',
  }), /NEXT_PUBLIC_API_URL/);
  const missingProxy = { ...validProductionEnvironment };
  delete missingProxy.TRUST_PROXY;
  assert.throws(() => validateRuntimeEnvironment(missingProxy), /TRUST_PROXY/);
});

test('accepts a valid production origin and normalizes proxy hop counts', () => {
  const config = validateRuntimeEnvironment(validProductionEnvironment);
  assert.deepEqual(config.WEB_ORIGIN, [
    'https://laundry.example.com',
    'https://laundry-map-alpha.vercel.app',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'https://*.vercel.app',
  ]);
  assert.equal(config.isAllowedOrigin('https://laundry-map-git-main.vercel.app'), true);
  assert.equal(config.isAllowedOrigin('https://unrelated.example.com'), false);
  assert.equal(config.NEXT_PUBLIC_API_URL, 'https://api.laundry.example.com');
  assert.equal(config.TRUST_PROXY, 1);
  assert.deepEqual(config.socketTransports, ['websocket', 'polling']);
});

test('accepts CORS_ORIGIN and merges it with WEB_ORIGIN aliases', () => {
  const config = validateRuntimeEnvironment({
    ...validProductionEnvironment,
    CORS_ORIGIN: 'https://laundrymap.ng,https://www.laundrymap.ng',
  });
  assert.deepEqual(config.WEB_ORIGIN, [
    'https://laundrymap.ng',
    'https://www.laundrymap.ng',
    'https://laundry.example.com',
    'https://laundry-map-alpha.vercel.app',
    'http://localhost:3000',
    'http://localhost:3001',
    'http://127.0.0.1:3000',
    'https://*.vercel.app',
  ]);
  assert.equal(config.isAllowedOrigin('http://127.0.0.1:3000'), true);
  assert.equal(config.isAllowedOrigin('http://localhost:3001'), true);
});

test('allows an explicit ALLOWED_ORIGINS list to extend the defaults', () => {
  const config = validateRuntimeEnvironment({
    ...validProductionEnvironment,
    ALLOWED_ORIGINS: 'https://staging.laundry.example.com',
  });
  assert.equal(config.isAllowedOrigin('https://staging.laundry.example.com'), true);
  assert.equal(config.isAllowedOrigin('https://example.vercel.app'), true);
  assert.equal(config.isAllowedOrigin('http://staging.laundry.example.com'), false);
});