import { Router } from 'express';
import { bookSummary } from './catalog.js';
import { inTransaction } from './db.js';
import { jsonBody, notFound, parseInput, Problem } from './http.js';
import { cartItem, resourceId } from './validation.js';

async function ensureCart(db, accountId) {
  await db.query('INSERT INTO carts (account_id) VALUES ($1) ON CONFLICT (account_id) DO NOTHING', [accountId]);
}

export async function lockedCart(db, accountId) {
  await ensureCart(db, accountId);
  const { rows: [cart] } = await db.query('SELECT id FROM carts WHERE account_id = $1 FOR UPDATE', [accountId]);
  return cart.id;
}

export function touchCart(db, cartId) {
  return db.query('UPDATE carts SET updated_at = clock_timestamp() WHERE id = $1', [cartId]);
}

async function readCart(db, accountId) {
  const { rows: [cart] } = await db.query(`
    SELECT c.id, c.updated_at AS "updatedAt", COALESCE(sum(ci.quantity), 0)::int AS "totalQuantity",
      COALESCE(sum(b.price * ci.quantity), 0)::float8 AS subtotal,
      COALESCE(jsonb_agg(jsonb_build_object(
        'book', ${bookSummary}, 'quantity', ci.quantity, 'unitPrice', b.price,
        'lineTotal', b.price * ci.quantity
      ) ORDER BY lower(b.title), b.id) FILTER (WHERE ci.book_id IS NOT NULL), '[]'::jsonb) AS items
    FROM carts c
    LEFT JOIN cart_items ci ON ci.cart_id = c.id
    LEFT JOIN books b ON b.id = ci.book_id
    LEFT JOIN publishers p ON p.id = b.publisher_id
    WHERE c.account_id = $1
    GROUP BY c.id
  `, [accountId]);
  return cart;
}

export function cartRoutes(pool) {
  const router = Router();

  router.get('/', async (request, response) => {
    await ensureCart(pool, request.account.id);
    response.json(await readCart(pool, request.account.id));
  });

  router.put('/items/:bookId', jsonBody, async (request, response) => {
    const bookId = resourceId(request.params.bookId);
    const { quantity } = parseInput(cartItem, request.body);
    const accountId = request.account.id;
    const cart = await inTransaction(pool, async (db) => {
      const cartId = await lockedCart(db, accountId);
      const { rows: [book] } = await db.query(
        'SELECT id, title, stock FROM books WHERE id = $1 AND deleted_at IS NULL FOR SHARE', [bookId],
      );
      if (!book) throw notFound('Книга не найдена');
      if (quantity > book.stock) {
        throw new Problem(409, 'insufficient_stock', 'Недостаточно книг на складе', {
          unavailableItems: [{
            bookId: book.id,
            title: book.title,
            requested: quantity,
            available: book.stock,
          }],
        });
      }
      const changed = await db.query(`
        INSERT INTO cart_items (cart_id, book_id, quantity) VALUES ($1, $2, $3)
        ON CONFLICT (cart_id, book_id) DO UPDATE SET quantity = EXCLUDED.quantity
        WHERE cart_items.quantity IS DISTINCT FROM EXCLUDED.quantity
      `, [cartId, bookId, quantity]);
      if (changed.rowCount) await touchCart(db, cartId);
      return readCart(db, accountId);
    });
    response.json(cart);
  });

  router.delete('/items/:bookId', async (request, response) => {
    const bookId = resourceId(request.params.bookId);
    await inTransaction(pool, async (db) => {
      const cartId = await lockedCart(db, request.account.id);
      const { rowCount } = await db.query('DELETE FROM cart_items WHERE cart_id = $1 AND book_id = $2', [cartId, bookId]);
      if (!rowCount) return;
      await touchCart(db, cartId);
    });
    response.sendStatus(204);
  });

  router.delete('/', async (request, response) => {
    await inTransaction(pool, async (db) => {
      const cartId = await lockedCart(db, request.account.id);
      const { rowCount } = await db.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
      if (rowCount) await touchCart(db, cartId);
    });
    response.sendStatus(204);
  });

  return router;
}
