import { Router } from 'express';
import { lockedCart, touchCart } from './cart.js';
import { inTransaction } from './db.js';
import { jsonBody, location, notFound, parseInput, Problem } from './http.js';
import { orderQuery, orderRequest, pageOffset, resourceId } from './validation.js';

const deliveryFee = { courier: '5.00', pickup: '0.00', post: '4.00' };
const giftWrapFee = '3.00';

const orderView = `jsonb_build_object(
  'id', o.id, 'status', o.status, 'giftWrap', o.gift_wrap, 'total', o.total,
  'createdAt', o.created_at, 'confirmedAt', o.confirmed_at, 'shippedAt', o.shipped_at,
  'delivery', jsonb_build_object(
    'method', o.delivery_method, 'city', o.delivery_city, 'street', o.delivery_street,
    'house', o.delivery_house, 'apartment', o.delivery_apartment, 'recipientName', o.recipient_name
  ),
  'items', ARRAY(
    SELECT jsonb_build_object('bookId', i.book_id, 'title', i.book_title, 'quantity', i.quantity,
      'unitPrice', i.unit_price, 'lineTotal', i.unit_price * i.quantity)
    FROM order_items i JOIN books b ON b.id = i.book_id
    WHERE i.order_id = o.id ORDER BY i.book_id
  )
)`;

async function findOrder(db, accountId, orderId) {
  const { rows: [row] } = await db.query(`
    SELECT ${orderView} AS item FROM customer_orders o WHERE o.account_id = $1 AND o.id = $2
  `, [accountId, orderId]);
  if (!row) throw notFound('Заказ не найден');
  return row.item;
}

async function createOrder(pool, accountId, { delivery, giftWrap }) {
  return inTransaction(pool, async (db) => {
    const cartId = await lockedCart(db, accountId);
    // Lock the books in the same order for every checkout, even across different carts.
    const { rows: items } = await db.query(`
      SELECT b.id AS "bookId", b.title, ci.quantity AS requested,
        CASE WHEN b.deleted_at IS NULL THEN b.stock ELSE 0 END AS available
      FROM cart_items ci JOIN books b ON b.id = ci.book_id
      WHERE ci.cart_id = $1 ORDER BY b.id FOR NO KEY UPDATE OF b
    `, [cartId]);
    if (!items.length) {
      throw new Problem(409, 'empty_cart', 'Корзина пуста', { detail: 'Добавьте книги перед оформлением заказа.' });
    }
    const unavailableItems = items.filter(({ requested, available }) => requested > available);
    if (unavailableItems.length) {
      throw new Problem(409, 'insufficient_stock', 'Недостаточно книг на складе', { unavailableItems });
    }

    const { rows: [{ id }] } = await db.query(`
      INSERT INTO customer_orders (
        account_id, delivery_method, delivery_city, delivery_street, delivery_house,
        delivery_apartment, recipient_name, gift_wrap, total
      ) SELECT $1, $2, $3, $4, $5, $6, $7, $8, sum(b.price * ci.quantity) + $9::numeric + $10::numeric
      FROM cart_items ci JOIN books b ON b.id = ci.book_id WHERE ci.cart_id = $11
      RETURNING id
    `, [accountId, delivery.method, delivery.city, delivery.street, delivery.house, delivery.apartment,
      delivery.recipientName, giftWrap, deliveryFee[delivery.method], giftWrap ? giftWrapFee : '0.00', cartId]);
    await db.query(`
      INSERT INTO order_items (order_id, book_id, quantity, unit_price, book_title)
      SELECT $1, ci.book_id, ci.quantity, b.price, b.title
      FROM cart_items ci JOIN books b ON b.id = ci.book_id WHERE ci.cart_id = $2
    `, [id, cartId]);
    await db.query(`
      UPDATE books b SET stock = b.stock - ci.quantity
      FROM cart_items ci WHERE ci.cart_id = $1 AND b.id = ci.book_id
    `, [cartId]);
    await db.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);
    await touchCart(db, cartId);
    return findOrder(db, accountId, id);
  });
}

export function orderRoutes(pool) {
  const router = Router();

  router.get('/', async (request, response) => {
    const query = parseInput(orderQuery, request.query, 400);
    const { rows: [{ items, total }] } = await pool.query(`
      WITH matching AS (
        SELECT * FROM customer_orders WHERE account_id = $1 AND ($2::text IS NULL OR status = $2)
      )
      SELECT ARRAY(
        SELECT ${orderView} FROM matching o ORDER BY o.created_at DESC, o.id
        LIMIT $3 OFFSET $4
      ) AS items, (SELECT count(*)::int FROM matching) AS total
    `, [request.account.id, query.status, query.pageSize, pageOffset(query)]);
    response.json({ items, page: query.page, pageSize: query.pageSize, total });
  });

  router.post('/', jsonBody, async (request, response) => {
    const input = parseInput(orderRequest, request.body);
    const order = await createOrder(pool, request.account.id, input);
    response.status(201).location(location(request, `/${order.id}`)).json(order);
  });

  router.get('/:orderId', async (request, response) => {
    response.json(await findOrder(pool, request.account.id, resourceId(request.params.orderId)));
  });

  return router;
}
