import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { createApp } from '../src/app.js';

async function withServer(run) {
  const server = createApp({ pool: {}, jwtSecret: 'test-secret-that-is-long-enough-1234' }).listen(0, '127.0.0.1');
  await once(server, 'listening');
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { await new Promise((resolve) => server.close(resolve)); }
}

test('login attempts are limited and return a 429 problem response', async () => {
  await withServer(async (baseUrl) => {
    for (let i = 0; i < 20; i++) {
      const response = await fetch(`${baseUrl}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      assert.notEqual(response.status, 429);
    }
    const response = await fetch(`${baseUrl}/v1/auth/login`, { method: 'POST' });
    assert.equal(response.status, 429);
    assert.equal((await response.json()).code, 'rate_limit_exceeded');
    assert.ok(response.headers.get('retry-after'));
  });
});

test('the API limit is enforced while health remains available', async () => {
  await withServer(async (baseUrl) => {
    for (let i = 0; i < 300; i++) {
      const response = await fetch(`${baseUrl}/v1/missing`);
      assert.equal(response.status, 404);
    }
    assert.equal((await fetch(`${baseUrl}/v1/missing`)).status, 429);
    assert.equal((await fetch(`${baseUrl}/health`)).status, 200);
  });
});

test('higher limits require both test mode and the E2E flag', async () => {
  const oldNodeEnv = process.env.NODE_ENV;
  const oldE2e = process.env.BOOKBOX_E2E;
  try {
    process.env.BOOKBOX_E2E = '1';
    for (const [mode, expected] of [['production', 429], ['test', 422]]) {
      process.env.NODE_ENV = mode;
      await withServer(async (baseUrl) => {
        let response;
        for (let i = 0; i < 21; i++) {
          response = await fetch(`${baseUrl}/v1/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        }
        assert.equal(response.status, expected);
      });
    }
  } finally {
    if (oldNodeEnv === undefined) delete process.env.NODE_ENV; else process.env.NODE_ENV = oldNodeEnv;
    if (oldE2e === undefined) delete process.env.BOOKBOX_E2E; else process.env.BOOKBOX_E2E = oldE2e;
  }
});
