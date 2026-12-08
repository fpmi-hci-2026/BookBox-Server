import { readdir, readFile } from 'node:fs/promises';
import pg from 'pg';

const migrationsDirectory = new URL('../db/migrations/', import.meta.url);

export function createPool(connectionString, options = {}) {
  if (!connectionString) throw new Error('Set DATABASE_URL to a PostgreSQL connection URL.');
  return new pg.Pool({ connectionString, connectionTimeoutMillis: 5000, options: '-c timezone=UTC', ...options });
}

export async function inTransaction(pool, run) {
  const client = await pool.connect();
  let releaseError;
  try {
    await client.query('BEGIN');
    const result = await run(client);
    await client.query('COMMIT');
    return result;
  } catch (error) {
    try {
      await client.query('ROLLBACK');
    } catch (rollbackError) {
      releaseError = rollbackError;
    }
    throw error;
  } finally {
    client.release(releaseError);
  }
}

export async function migrate(pool) {
  const files = (await readdir(migrationsDirectory)).filter((file) => file.endsWith('.sql')).sort();
  return inTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext('bookbox-schema-migrations'))");
    await db.query(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version text PRIMARY KEY,
        applied_at timestamptz NOT NULL DEFAULT now()
      )
    `);
    const { rows } = await db.query('SELECT version FROM schema_migrations');
    const applied = new Set(rows.map(({ version }) => version));
    const changes = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      await db.query(await readFile(new URL(file, migrationsDirectory), 'utf8'));
      await db.query('INSERT INTO schema_migrations (version) VALUES ($1)', [file]);
      changes.push(file);
    }
    return changes;
  });
}

export async function seed(pool) {
  const sql = await readFile(new URL('../db/seed.sql', import.meta.url), 'utf8');
  await inTransaction(pool, (db) => db.query(sql));
}
