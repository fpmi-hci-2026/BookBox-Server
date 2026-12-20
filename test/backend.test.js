import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { migrate, seed } from '../src/db.js';
import { startTestServer } from '../test-support/start-test-server.js';

const masterAndMargarita = '40000000-0000-4000-8000-000000000001';
const dune = '40000000-0000-4000-8000-000000000002';
const nineteenEightyFour = '40000000-0000-4000-8000-000000000003';
const lastCopy = '40000000-0000-4000-8000-000000000005';
const missingBook = '40000000-0000-4000-8000-000000000099';

const delivery = { method: 'courier', city: 'Минск', street: 'Книжная', house: '12', recipientName: 'Анна' };
const password = 'example-test-password';
let stop;
let pool;
let baseUrl;

before(async () => {
  ({ pool, baseUrl, stop } = await startTestServer(process.env.TEST_DATABASE_URL));
});

after(async () => {
  await stop?.();
});

async function request(path, { method = 'GET', token, data } = {}) {
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (data !== undefined) headers['Content-Type'] = 'application/json';
  const response = await fetch(`${baseUrl}${path}`, { method, headers, body: JSON.stringify(data) });
  return { status: response.status, headers: response.headers, body: response.status === 204 ? undefined : await response.json() };
}

async function register(email) {
  const result = await request('/v1/auth/register', { method: 'POST', data: { email, password, displayName: 'Анна' } });
  assert.equal(result.status, 201);
  return result.body;
}

function setQuantity(token, book, quantity) {
  return request(`/v1/me/cart/items/${book}`, { method: 'PUT', token, data: { quantity } });
}

function checkout(token, giftWrap = false) {
  return request('/v1/me/orders', { method: 'POST', token, data: { delivery, giftWrap } });
}

test('migration and demo data are repeatable', async () => {
  assert.deepEqual(await migrate(pool), []);
  const { rows: applied } = await pool.query('SELECT version FROM schema_migrations');
  assert.deepEqual(applied.map(({ version }) => version).sort(), ['001_initial_schema.sql', '002_catalog_administration.sql']);
  await seed(pool);
  const { rows: [{ books, roles }] } = await pool.query(`
    SELECT (SELECT count(*)::int FROM books) AS books, (SELECT count(*)::int FROM roles) AS roles
  `);
  assert.equal(books, 5);
  assert.equal(roles, 3);
});

test('public catalog supports searches, filters, stable pages, details and lookups', async () => {
  assert.equal((await request('/health')).body.status, 'ok');
  const page = await request('/v1/books?maxPrice=30&sort=price_asc&pageSize=2');
  assert.equal(page.status, 200);
  assert.equal(page.headers.get('x-total-count'), '3');
  assert.equal(page.body.total, 3);
  assert.deepEqual(page.body.items.map((book) => book.price), [21.5, 24.9]);
  const next = await request('/v1/books?maxPrice=30&sort=price_asc&pageSize=2&page=2');
  assert.deepEqual(next.body.items.map((book) => book.price), [30]);
  const outside = await request('/v1/books?page=10000');
  assert.deepEqual(outside.body.items, []);
  assert.equal(outside.body.total, 5);

  const authors = new URLSearchParams({ q: 'булгаков', author: 'Булгаков', publicationYear: '2024', inStock: 'true' });
  const isbn = new URLSearchParams({ q: '978-5-04-118123-4' });
  for (const search of [authors, isbn]) {
    const result = await request(`/v1/books?${search}`);
    assert.deepEqual(result.body.items.map((book) => book.id), [masterAndMargarita]);
  }

  const detail = await request(`/v1/books/${masterAndMargarita}`);
  assert.equal(detail.status, 200);
  assert.equal(detail.body.authors[0].name, 'Михаил Булгаков');
  assert.match(detail.body.description, /Воланде/);
  assert.deepEqual(detail.body.rating, { average: 0, count: 0 });
  const lookups = new URLSearchParams({ genreId: detail.body.genres[0].id, publisherId: detail.body.publisher.id });
  assert.ok((await request(`/v1/books?${lookups}`)).body.items.some((book) => book.id === masterAndMargarita));
  assert.equal((await request(`/v1/books/${missingBook}`)).status, 404);
  assert.equal((await request('/v1/books?minPrice=90&maxPrice=10')).status, 400);
  assert.equal((await request('/v1/books?pageSize=101')).status, 400);
  assert.equal((await request('/v1/genres')).body.total, 4);
  assert.equal((await request('/v1/publishers')).body.total, 2);
});

test('registration, login, profile and role checks use stored accounts', async () => {
  const { account, accessToken } = await register('Buyer@Example.test');
  assert.equal(account.email, 'buyer@example.test');
  assert.deepEqual(account.roles, ['buyer']);
  assert.ok(!('passwordHash' in account));
  const { rows: [{ password_hash: hash }] } = await pool.query('SELECT password_hash FROM accounts WHERE id = $1', [account.id]);
  assert.match(hash, /^scrypt\$/);
  assert.ok(!hash.includes(password));

  const duplicate = await request('/v1/auth/register', { method: 'POST', data: { email: account.email, displayName: 'Другое имя', password } });
  assert.equal(duplicate.status, 409);
  const valid = await request('/v1/auth/login', { method: 'POST', data: { email: 'BUYER@example.test', password } });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.account.id, account.id);
  const failed = await request('/v1/auth/login', { method: 'POST', data: { email: account.email, password: 'wrong-password' } });
  const unknown = await request('/v1/auth/login', { method: 'POST', data: { email: 'absent@example.test', password } });
  assert.equal(failed.status, 401);
  assert.deepEqual(failed.body, unknown.body);
  assert.equal((await request('/v1/me')).status, 401);
  assert.equal((await request('/v1/me', { token: 'invalid' })).status, 401);

  const edit = await request('/v1/me', { method: 'PATCH', token: accessToken, data: { displayName: ' Анна П. ', phone: '+375 29 0000000' } });
  assert.equal(edit.body.displayName, 'Анна П.');
  assert.equal(edit.body.phone, '+375 29 0000000');
  const removePhone = await request('/v1/me', { method: 'PATCH', token: accessToken, data: { phone: null } });
  assert.equal(removePhone.body.phone, null);
  assert.equal(removePhone.body.displayName, 'Анна П.');
  assert.equal((await request('/v1/me', { token: valid.body.accessToken })).body.id, account.id);
  await pool.query("DELETE FROM account_roles WHERE account_id = $1 AND role_code = 'buyer'", [account.id]);
  assert.equal((await request('/v1/me/cart', { token: accessToken })).status, 403);
  assert.equal((await request('/v1/me/orders', { token: accessToken })).status, 403);
});

test('cart quantity is validated, repeat PUT is stable and carts are private', async () => {
  const { accessToken: token } = await register('cart@example.test');
  const { accessToken: other } = await register('other-cart@example.test');
  const first = await setQuantity(token, masterAndMargarita, 2);
  assert.equal(first.status, 200);
  assert.equal(first.body.subtotal, 49.8);
  assert.equal(first.body.totalQuantity, 2);
  assert.deepEqual((await setQuantity(token, masterAndMargarita, 2)).body, first.body);
  const invalid = await setQuantity(token, masterAndMargarita, 0);
  assert.equal(invalid.status, 422);
  assert.match(invalid.headers.get('content-type'), /application\/problem\+json/);
  assert.equal(invalid.body.errors[0].field, 'quantity');
  assert.equal((await setQuantity(token, masterAndMargarita, 100)).status, 422);
  assert.equal((await setQuantity(token, missingBook, 1)).status, 404);
  assert.deepEqual((await request('/v1/me/cart', { token: other })).body.items, []);
  assert.equal((await request(`/v1/me/cart/items/${masterAndMargarita}`, { method: 'DELETE', token })).status, 204);
  assert.equal((await request(`/v1/me/cart/items/${masterAndMargarita}`, { method: 'DELETE', token })).status, 204);
  const tooMany = await setQuantity(token, lastCopy, 2);
  assert.equal(tooMany.status, 409);
  assert.equal(tooMany.body.code, 'insufficient_stock');
  assert.deepEqual(
    tooMany.body.unavailableItems.map(({ bookId, requested, available }) => ({ bookId, requested, available })),
    [{ bookId: lastCopy, requested: 2, available: 1 }],
  );
  await setQuantity(token, nineteenEightyFour, 1);
  assert.equal((await request('/v1/me/cart', { method: 'DELETE', token })).status, 204);
  assert.deepEqual((await request('/v1/me/cart', { token })).body.items, []);
});

test('order reserves stock and keeps its price, delivery and ownership', async () => {
  const { accessToken: token } = await register('order@example.test');
  const { accessToken: other } = await register('stranger@example.test');
  await setQuantity(token, masterAndMargarita, 2);
  const result = await checkout(token, true);
  assert.equal(result.status, 201);
  const order = result.body;
  assert.equal(result.headers.get('location'), `${baseUrl}/v1/me/orders/${order.id}`);
  assert.equal(order.status, 'pending_payment');
  assert.equal(order.total, 57.8);
  assert.equal(order.items[0].unitPrice, 24.9);
  assert.equal(order.delivery.recipientName, 'Анна');
  assert.deepEqual((await request('/v1/me/cart', { token })).body.items, []);
  assert.equal((await request(`/v1/books/${masterAndMargarita}`)).body.stock, 10);
  await pool.query('UPDATE books SET price = 999 WHERE id = $1', [masterAndMargarita]);
  assert.deepEqual((await request(`/v1/me/orders/${order.id}`, { token })).body, order);
  assert.equal((await request('/v1/me/orders?status=pending_payment&pageSize=1', { token })).body.items[0].id, order.id);
  assert.equal((await request('/v1/me/orders?status=paid', { token })).body.total, 0);
  assert.equal((await request(`/v1/me/orders/${order.id}`, { token: other })).status, 404);
  assert.equal((await request('/v1/me/orders', { token: other })).body.total, 0);
});

test('empty cart and insufficient stock leave orders, cart and stock consistent', async () => {
  const { accessToken: token } = await register('shortage@example.test');
  const empty = await checkout(token);
  assert.equal(empty.status, 409);
  assert.equal(empty.body.code, 'empty_cart');
  assert.equal((await request('/v1/me/orders', { method: 'POST', token, data: { delivery } })).status, 422);
  const outOfStock = await setQuantity(token, dune, 1);
  assert.equal(outOfStock.status, 409);
  assert.equal(outOfStock.body.code, 'insufficient_stock');
  assert.deepEqual(outOfStock.body.unavailableItems, [{ bookId: dune, title: 'Дюна', requested: 1, available: 0 }]);
  const cart = await setQuantity(token, nineteenEightyFour, 2);
  await pool.query('UPDATE books SET stock = 1 WHERE id = $1', [nineteenEightyFour]);
  try {
    const shortage = await checkout(token);
    assert.equal(shortage.status, 409);
    assert.equal(shortage.body.code, 'insufficient_stock');
    assert.deepEqual(shortage.body.unavailableItems, [{ bookId: nineteenEightyFour, title: '1984', requested: 2, available: 1 }]);
    const preserved = (await request('/v1/me/cart', { token })).body;
    assert.equal(preserved.totalQuantity, cart.body.totalQuantity);
    assert.deepEqual(preserved.items.map(({ book, quantity }) => [book.id, quantity]),
      [[nineteenEightyFour, 2]]);
    assert.equal((await request('/v1/me/orders', { token })).body.total, 0);
  } finally {
    await pool.query('UPDATE books SET stock = 8 WHERE id = $1', [nineteenEightyFour]);
  }
});

test('parallel checkouts allow only one reservation of the last copy', async () => {
  const { accessToken: first } = await register('first@example.test');
  const { accessToken: second } = await register('second@example.test');
  await Promise.all([setQuantity(first, lastCopy, 1), setQuantity(second, lastCopy, 1)]);
  const results = await Promise.all([checkout(first), checkout(second)]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
  const loser = results[0].status === 409 ? first : second;
  assert.equal((await request('/v1/me/cart', { token: loser })).body.items[0].book.id, lastCopy);
  await seed(pool);
  assert.equal((await request(`/v1/books/${lastCopy}`)).body.stock, 0);
});

test('parallel checkouts of one cart cannot create a duplicate order', async () => {
  const { accessToken: token } = await register('double@example.test');
  await setQuantity(token, nineteenEightyFour, 1);
  const results = await Promise.all([checkout(token), checkout(token)]);
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409]);
  assert.equal(results.find(({ status }) => status === 409).body.code, 'empty_cart');
  assert.equal((await request('/v1/me/orders', { token })).body.total, 1);
  assert.equal((await request(`/v1/books/${nineteenEightyFour}`)).body.stock, 7);
});
