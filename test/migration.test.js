import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { createPool, migrate, seed } from '../src/db.js';

test('lab 9 migration upgrades existing orders and backfills title snapshots', async () => {
  const schema = `upgrade_${randomUUID().replaceAll('-', '')}`;
  const master = createPool(process.env.TEST_DATABASE_URL);
  const pool = createPool(process.env.TEST_DATABASE_URL, { options: `-c search_path=${schema} -c timezone=UTC` });
  let created = false;
  try {
    await master.query(`CREATE SCHEMA ${schema}`);
    created = true;
    await pool.query(await readFile(new URL('../db/migrations/001_initial_schema.sql', import.meta.url), 'utf8'));
    await pool.query("CREATE TABLE schema_migrations (version text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now()); INSERT INTO schema_migrations(version) VALUES ('001_initial_schema.sql')");
    await seed(pool);
    const { rows: [account] } = await pool.query("INSERT INTO accounts(email,password_hash,display_name) VALUES ('upgrade@example.test','unused-fixture','Покупатель') RETURNING id");
    const { rows: [order] } = await pool.query(`INSERT INTO customer_orders
      (account_id,delivery_method,delivery_city,delivery_street,delivery_house,recipient_name,total)
      VALUES ($1,'pickup','Минск','Книжная','1','Покупатель',24.9) RETURNING id`, [account.id]);
    await pool.query("INSERT INTO order_items(order_id,book_id,quantity,unit_price) VALUES ($1,'40000000-0000-4000-8000-000000000001',1,24.9)", [order.id]);
    assert.deepEqual(await migrate(pool), ['002_catalog_administration.sql']);
    assert.deepEqual(await migrate(pool), []);
    await pool.query("UPDATE books SET title='Изменённое название', deleted_at=now() WHERE id='40000000-0000-4000-8000-000000000001'");
    const { rows: [item] } = await pool.query('SELECT book_title, unit_price::float8 AS price FROM order_items WHERE order_id=$1', [order.id]);
    assert.equal(item.book_title, 'Мастер и Маргарита');
    assert.equal(item.price, 24.9);
  } finally {
    await pool.end();
    try { if (created) await master.query(`DROP SCHEMA ${schema} CASCADE`); }
    finally { await master.end(); }
  }
});
