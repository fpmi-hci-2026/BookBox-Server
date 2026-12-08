import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createApp } from '../src/app.js';
import { createPool, migrate, seed } from '../src/db.js';

export async function startTestServer(databaseUrl) {
  if (!databaseUrl) throw new Error('Set TEST_DATABASE_URL to a PostgreSQL test database.');

  const schema = `bookbox_test_${randomBytes(8).toString('hex')}`;
  const master = createPool(databaseUrl);
  const pool = createPool(databaseUrl, { options: `-c search_path=${schema} -c timezone=UTC` });
  let server;
  let schemaCreated = false;

  async function stop() {
    if (server?.listening) await new Promise((resolve) => server.close(resolve));
    await pool.end();
    try {
      if (schemaCreated) await master.query(`DROP SCHEMA ${schema} CASCADE`);
    } finally {
      await master.end();
    }
  }

  try {
    await master.query(`CREATE SCHEMA ${schema}`);
    schemaCreated = true;
    await migrate(pool);
    await seed(pool);
    const app = createApp({ pool, jwtSecret: randomBytes(32).toString('hex') });
    server = app.listen(0, '127.0.0.1');
    await once(server, 'listening');
    return { pool, baseUrl: `http://127.0.0.1:${server.address().port}`, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}
