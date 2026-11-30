import assert from 'node:assert/strict';
import test from 'node:test';
import { apiJson, fetchApi, resolveApiBaseUrl } from './api-client';

process.env.NEXT_PUBLIC_API_URL = 'https://api.laundrymap.ng';

test('normalizes trailing slashes from the configured API origin', () => {
  assert.equal(resolveApiBaseUrl('https://api.laundrymap.ng///', true), 'https://api.laundrymap.ng');
});

test('does not send API requests to a different origin', async () => {
  await assert.rejects(fetchApi('https://attacker.example/api/orders'), /configured API origin/);
});

test('reports structured errors for non-JSON API responses', async () => {
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousFetch = globalThis.fetch;
  process.env.NEXT_PUBLIC_API_URL = 'https://api.laundrymap.ng';
  globalThis.fetch = async () => new Response('upstream unavailable', {
    status: 502,
    headers: { 'content-type': 'text/plain' },
  });
  try {
    await assert.rejects(apiJson('/api/orders'), /status 502/);
  } finally {
    globalThis.fetch = previousFetch;
    if (previousApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousApiUrl;
  }
});
