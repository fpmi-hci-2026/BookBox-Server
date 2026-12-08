import { createApp } from './app.js';
import { createPool } from './db.js';

const host = process.env.HOST || '127.0.0.1';
const port = Number(process.env.PORT || 3000);
const pool = createPool(process.env.DATABASE_URL);
const app = createApp({ pool, jwtSecret: process.env.JWT_SECRET });

pool.on('error', (error) => console.error('PostgreSQL connection error:', error.message));
await pool.query('SELECT 1');

const server = app.listen(port, host);
server.on('listening', () => console.log(`BookBox API listening on http://${host}:${server.address().port}`));
server.on('error', async (error) => {
  console.error(error);
  process.exitCode = 1;
  await pool.end();
});

function shutdown() {
  server.close(() => pool.end());
}

process.once('SIGINT', shutdown);
process.once('SIGTERM', shutdown);
