import assert from 'node:assert/strict';
import test from 'node:test';
import { serializeError } from './error-serialization.js';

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
