import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';

const allowedOrigin = 'https://bookbox-web.onrender.com';

async function withServer(run) {
  process.env.CORS_ORIGINS = allowedOrigin;
  const app = createApp({ pool: {}, jwtSecret: 'test-secret-that-is-long-enough-1234' });
  const server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  try {
    await run(`http://127.0.0.1:${server.address().port}`);
  } finally {
    delete process.env.CORS_ORIGINS;
    await new Promise((resolve) => server.close(resolve));
  }
}

test('the preflight request returns the configured origin', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/v1/books`, {
      method: 'OPTIONS',
      headers: { Origin: allowedOrigin, 'Access-Control-Request-Method': 'GET' },
    });
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('access-control-allow-origin'), allowedOrigin);
    assert.match(response.headers.get('access-control-allow-methods') || '', /GET/);
    assert.match(response.headers.get('access-control-allow-headers') || '', /Authorization/);
  });
});

test('an unlisted origin receives no CORS permission', async () => {
  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/v1/books`, {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.invalid', 'Access-Control-Request-Method': 'GET' },
    });
    assert.equal(response.headers.get('access-control-allow-origin'), null);
  });
});
