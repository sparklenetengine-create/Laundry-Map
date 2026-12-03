import assert from 'node:assert/strict';
import test from 'node:test';
import { publicDatabaseFailure, serializeError } from './error-serialization.js';

test('serializes database error diagnostics into structured fields', () => {
  const error = Object.assign(new Error('relation "vendors" does not exist'), {
    code: '42P01',
    detail: 'The table is missing',
  });

  assert.deepEqual(serializeError(error), {
    message: 'relation "vendors" does not exist',
    code: '42P01',
    detail: 'The table is missing',
    stack: error.stack,
  });
});

test('serializes non-Error failures without throwing', () => {
  assert.deepEqual(serializeError('redis unavailable'), { message: 'redis unavailable' });
});

test('exposes actionable JSON-safe responses for database readiness and connectivity failures', () => {
  assert.deepEqual(publicDatabaseFailure(Object.assign(new Error('missing relation'), { code: '42P01' })), {
    status: 503,
    error: 'The service database schema is not ready. Retry after migrations complete.',
  });
  assert.deepEqual(publicDatabaseFailure(Object.assign(new Error('circuit breaker open'), { code: 'XX000' })), {
    status: 503,
    error: 'The database is temporarily unavailable. Please try again shortly.',
  });
  assert.equal(publicDatabaseFailure(Object.assign(new Error('bad query'), { code: '42601' })), null);
});
