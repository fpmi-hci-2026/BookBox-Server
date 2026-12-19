import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { startTestServer } from '../test-support/start-test-server.js';

let fixture;
before(async () => { fixture = await startTestServer(process.env.TEST_DATABASE_URL); });
after(async () => { await fixture?.stop(); });

async function send(path, method = 'GET', token, data) {
  const response = await fetch(`${fixture.baseUrl}/v1${path}`, {
    method, headers: { ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(data === undefined ? {} : { 'Content-Type': 'application/json' }) }, body: JSON.stringify(data),
  });
  return { status: response.status, headers: response.headers,
    body: response.status === 204 ? null : await response.json() };
}
async function user(name, admin = false) {
  const result = await send('/auth/register', 'POST', undefined,
    { email: `${name}@example.test`, password: 'feature-test-password', displayName: name, roles: ['admin'] });
  assert.equal(result.status, 201);
  assert.deepEqual(result.body.account.roles, ['buyer']);
  if (admin) await fixture.pool.query("INSERT INTO account_roles (account_id, role_code) VALUES ($1,'admin')", [result.body.account.id]);
  return result.body.accessToken;
}
const input = (title) => ({ title, authors: ['Автор проверки'],
  publisherId: '10000000-0000-4000-8000-000000000001',
  genreIds: ['30000000-0000-4000-8000-000000000001'], price: 12.35, stock: 5,
  description: 'Проверка административного каталога.', isbn: null, publicationYear: 2026, preorderEnabled: false });
const delivery = { method: 'pickup', city: 'Минск', street: 'Книжная', house: '1', recipientName: 'Покупатель' };

test('admin CRUD enforces roles, validates references and rolls back conflicting edits', async () => {
  const buyer = await user('admin-access-buyer');
  const admin = await user('admin-access-owner', true);
  assert.equal((await send('/admin/books')).status, 401);
  assert.equal((await send('/admin/books', 'GET', buyer)).status, 403);
  assert.equal((await send('/admin/books', 'POST', buyer, input('Запрещено'))).status, 403);
  for (const invalid of [{ ...input(''), title: ' ' }, { ...input('Цена'), price: -1 },
    { ...input('Точность'), price: 1.234 }, { ...input('Остаток'), stock: 0.5 },
    { ...input('Автор'), authors: [] }, { ...input('Жанр'), genreIds: ['30000000-0000-4000-8000-000000000099'] },
    { ...input('Издательство'), publisherId: '10000000-0000-4000-8000-000000000099' }]) {
    assert.equal((await send('/admin/books', 'POST', admin, invalid)).status, 422);
  }
  const data = { ...input('CRUD проверка'), isbn: 'lab9-unique-isbn' };
  const created = await send('/admin/books', 'POST', admin, data);
  assert.equal(created.status, 201);
  const id = created.body.id;
  assert.equal(created.headers.get('location'), `${fixture.baseUrl}/v1/admin/books/${id}`);
  assert.equal(created.body.authors[0].name, data.authors[0]);
  assert.equal((await send(`/books/${id}`)).body.title, data.title);
  assert.equal((await send('/admin/books?q=CRUD&pageSize=1', 'GET', admin)).body.total, 1);
  assert.equal((await send('/admin/books', 'POST', admin, data)).status, 409);
  const conflict = await send(`/admin/books/${id}`, 'PUT', admin,
    { ...data, title: 'Не должно сохраниться', isbn: '978-5-04-118123-4' });
  assert.equal(conflict.status, 409);
  assert.equal((await send(`/books/${id}`)).body.title, data.title);
  assert.equal((await send(`/admin/books/${id}`, 'PUT', buyer, data)).status, 403);
  assert.equal((await send(`/admin/books/${id}`, 'DELETE', buyer)).status, 403);
  const edited = await send(`/admin/books/${id}`, 'PUT', admin,
    { ...data, title: 'Изменённая книга', price: 15.99, authors: ['Другой автор'] });
  assert.equal(edited.status, 200);
  assert.equal(edited.body.price, 15.99);
  assert.equal(edited.body.authors[0].name, 'Другой автор');
  assert.equal((await send(`/admin/books/${id}`, 'DELETE', admin)).status, 204);
  assert.equal((await send(`/admin/books/${id}`, 'DELETE', admin)).status, 204);
  assert.equal((await send(`/books/${id}`)).status, 404);
  assert.equal((await send(`/admin/books/${id}`, 'GET', admin)).status, 404);
});

test('archive preserves order snapshots and rejects checkout of books already in a cart', async () => {
  const admin = await user('archive-admin', true);
  const buyer = await user('archive-buyer');
  const second = await user('archive-other');
  const data = input('Название при покупке');
  const { body: book } = await send('/admin/books', 'POST', admin, data);
  await send(`/me/cart/items/${book.id}`, 'PUT', buyer, { quantity: 1 });
  const order = await send('/me/orders', 'POST', buyer, { delivery, giftWrap: false });
  assert.equal(order.status, 201);
  assert.equal(order.body.items[0].title, data.title);
  await send(`/me/cart/items/${book.id}`, 'PUT', second, { quantity: 2 });
  await send(`/admin/books/${book.id}`, 'PUT', admin, { ...data, title: 'Новое название', price: 99, stock: 4 });
  assert.deepEqual((await send(`/me/orders/${order.body.id}`, 'GET', buyer)).body, order.body);
  await send(`/admin/books/${book.id}`, 'DELETE', admin);
  assert.deepEqual((await send(`/me/orders/${order.body.id}`, 'GET', buyer)).body, order.body);
  assert.equal((await send(`/books?q=${encodeURIComponent('Новое название')}`)).body.total, 0);
  const cart = await send('/me/cart', 'GET', second);
  assert.equal(cart.body.items[0].book.archived, true);
  assert.equal(cart.body.items[0].book.stock, 0);
  assert.equal((await send(`/me/cart/items/${book.id}`, 'PUT', second, { quantity: 1 })).status, 404);
  const refused = await send('/me/orders', 'POST', second, { delivery, giftWrap: false });
  assert.equal(refused.status, 409);
  assert.equal(refused.body.unavailableItems[0].available, 0);
  assert.equal((await send('/me/cart', 'GET', second)).body.items.length, 1);
  assert.equal((await send('/me/orders', 'GET', second)).body.total, 0);
  assert.equal((await send(`/me/cart/items/${book.id}`, 'DELETE', second)).status, 204);
});

test('roles are checked from the database on every admin request', async () => {
  const token = await user('revoked-admin', true);
  assert.equal((await send('/admin/books', 'GET', token)).status, 200);
  await fixture.pool.query("DELETE FROM account_roles WHERE role_code='admin' AND account_id=(SELECT id FROM accounts WHERE email='revoked-admin@example.test')");
  assert.equal((await send('/admin/books', 'GET', token)).status, 403);
});
